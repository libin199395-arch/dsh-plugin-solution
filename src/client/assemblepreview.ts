/**
 * 合稿全文预览（全屏仿真 A4 排版）：
 *  - 顶部工具栏：标题 / 目录折叠 / 合稿提醒下拉 / 单页·双页·多页切换 / 缩放(35%~150% + 适合宽度 + Ctrl+滚轮) / 页码跳转 / 成品文件 / 确认合稿 →；
 *  - 左侧可折叠大纲目录：按层级缩进 + 编号 + 状态点，点击平滑定位并短暂高亮；
 *  - A4 纸页仿真：封面页、目录页（可点击跳转）、1~9 级标题、正文段落（〖粗〗/首行缩进/两端对齐）、题注、合并表格（超长表自动跨页并重复表头）、项目图片；
 *  - 大文档性能：IntersectionObserver 按可视范围懒渲染，视野外保留精确等高占位；
 *  - 右键菜单：复制选中文字 / 编辑本节内容（上层弹窗就地编辑，支持渲染编辑+分栏+仅源码+表格+插图，带选区定位词，保存后原地刷新保持滚动） / 确认本节 / 跳转到对应节点 / 编辑封面。
 */
import { createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { contentMediaUrl } from './mdview.js'
import { computeTableWidthPct, createEmptyMdTable, serializeMdTable, type MdTable } from './mdtable.js'
import { ArtifactEditModal } from './artifact-edit.js'
import { SvgEditorModal } from './svg-editor.js'
import { CommentPopover, PolishPopover } from './polish-popover.js'
import {
  commentSourceKey, commentSourceLabel, deleteProjectComment, fetchProjectComments,
  formatCommentDate, updateProjectCommentStatus,
  type CommentSourceFilter, type ProjectCommentView,
} from './comments-shared.js'
import { clampCtxMenuPos, resolvePolishTargetText, type CachedTextSelection } from './ctxmenu-pos.js'
import { PREVIEW_ZOOM_MAX, PREVIEW_ZOOM_MIN, calcPinchZoomState, clampPreviewZoom, touchPairMetrics } from './touch-gestures.js'
import { compareTexts, diffSegments } from './redline.js'
import {
  RenderedBlockEditor, insertBlockAfter, replaceBlockSlice,
  type FocusTableHint,
  type BlockImageUploadTarget, type EditableBlock,
} from './blockeditor.js'
import {
  computeTableSliceRowIndex,
  estimateParaLines,
  parseEditableBlocks,
  projectNodeMdToPreviewBlocks,
  removeDirectiveBlockSmart,
  splitParaAtLines,
  splitParagraphWithDirectives,
  stripInlineFormatMd,
  wrapBlockWithDirectives,
  type BlockStyleMeta,
} from './blockparse.js'
import { parseTableMerges } from '../tablemerge.js'
import { HeaderFieldInsertMenu, RibbonPlaceholderBar, type FormVarMenuField } from './unified-toolbar.js'
import { FORMAT_CHANGED_EVENT, cssFontFamily, formatPageNumByFmt, headingPrefixOf, loadEffectiveFormat, notifyFormatChanged, renderInlineRich, resolveFormatImageStyle, tableBorderStylesOf, cellBorderStylesOf } from './doc-render.js'
import { resolveCoverTextStyle } from '../covermd.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import { matchImagePageRule } from '../imagepagerule.js'
import type { DocFormatRecord } from '../formatlib.js'
import {
  COVER_A4_DEFAULT_IMG_CM, COVER_A4_H_CM, COVER_A4_LANDSCAPE_MAX_IMG_CM,
  COVER_A4_MAX_IMG_CM, COVER_A4_W_CM,
  coverWordLineHeight, renderCoverTable, splitCoverPages,
  type CoverPreviewCellLite, type CoverPreviewLineLite,
} from './cover-render.js'
import {
  CoverInteractivePreview, replaceCoverBlockSlice, serializeCoverBlock,
  type CoverTableBlock, type CoverTableStyle, type ProjectFormCatalogLite,
} from './coverblock.js'
import { ProjectCoverModal } from './cover-manager.js'
import { ConfirmDialog, HScrollBar, MdTableModal, UiIcon, useMobileNarrow } from './ui-shared.js'
import { replaceAllLiteral } from './search-modal.js'
import {
  applyHistoryRedo,
  applyHistoryUndo,
  countLiteralOccurrences,
  pushBatchHistory,
  pushSingleHistory,
  replaceHitInMarkdown,
  stripMarkdownBlockMarkers,
  type HistoryChange,
  type HistoryEntry,
} from './preview-find-replace.js'
import { VersionNoteModal } from './version-note.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import type {
  CoverLineSpec,
  DocHeadingStyle,
  DocPreviewBlock,
  DocPreviewNodeState,
  DocPreviewResult,
  DocPreviewSpec,
  DocPreviewTocItem,
  DocStyle,
} from '../docgen.js'
import type { TableCellSpec, TableColAlign } from '../tablemerge.js'

const A4_W = 794
const A4_H = 1123
const CM_PX = 37.795
const PT_PX = 96 / 72
const ZOOM_STEPS = [0.35, 0.5, 0.65, 0.75, 0.9, 1, 1.25, 1.5, 1.75, 2]

/**
 * 合稿全文预览里的标题前缀：优先按「当前生效格式」的编号预设渲染，
 * 与服务端给的 `headingNum`（纯计数器串，如 `1.1`）组合出 Word 里的真实编号样式。
 * 取不到格式 / headingNum 不是纯数字时，退回原样计数器（保证老版本服务端也能看）。
 */
function headingPrefixFor(docFormat: DocFormatRecord | null, level: number, headingNum: string | null | undefined): string {
  const raw = (headingNum ?? '').trim()
  if (raw === '') return ''
  if (docFormat == null) return raw + ' '
  const counters = raw.split('.').map((x) => Number(x))
  if (!counters.every((n) => Number.isFinite(n) && n > 0)) return raw + ' '
  const prefix = headingPrefixOf(docFormat.headingNumbering, level, counters)
  return prefix === '' ? raw + ' ' : prefix
}

function splitCoverPreviewPages(lines: CoverPreviewLineLite[]): Array<{ lines: CoverPreviewLineLite[]; orientation: 'portrait' | 'landscape' }> {
  return splitCoverPages(lines).filter((p) => p.lines.length > 0)
}

function fallbackCoverLinesFromSpec(specLines: CoverLineSpec[], dir: string): CoverPreviewLineLite[] {
  const out: CoverPreviewLineLite[] = []
  for (const ln of specLines) {
    if (ln.pageBreakBefore === true) out.push({ kind: 'pagebreak', orientation: ln.orientation })
    if (ln.orientation != null && ln.pageBreakBefore !== true && ln.blank !== true && ln.image == null && ln.table == null && ln.text === '') {
      out.push({ kind: 'orientation', orientation: ln.orientation })
      continue
    }
    if (ln.blank === true) {
      out.push({ kind: 'blank', spaceBefore: ln.spaceBefore, spaceAfter: ln.spaceAfter, lineSpacing: ln.lineSpacing })
      continue
    }
    if (ln.image != null && ln.image !== '') {
      const roleVal = (ln as { role?: 'body' | 'header' | 'footer' | 'background'; imageRole?: 'body' | 'header' | 'footer' | 'background' }).role
        ?? (ln as { imageRole?: 'body' | 'header' | 'footer' | 'background' }).imageRole
      out.push({
        kind: 'image',
        image: ln.image,
        imageUrl: contentMediaUrl(dir, ln.image),
        role: roleVal,
        width: ln.width,
        align: ln.align,
      })
      continue
    }
    if (ln.table != null) {
      out.push({
        kind: 'table',
        rows: ln.table.rows,
        cells: ln.table.cells as CoverPreviewCellLite[][] | undefined,
        colAligns: ln.table.colAligns,
        borderless: ln.table.borderless,
      })
      continue
    }
    out.push({
      kind: 'text',
      text: ln.text,
      font: ln.font,
      westFont: ln.westFont,
      size: ln.size,
      bold: ln.bold,
      italic: ln.italic,
      color: ln.color,
      align: ln.align,
      spaceBefore: ln.spaceBefore,
      spaceAfter: ln.spaceAfter,
      lineSpacing: ln.lineSpacing,
    })
  }
  return out
}

export type PreviewLayoutMode = 'single' | 'multi'

export interface AssemblePreviewModalProps {
  dir: string
  toast: (s: string) => void
  /** 点「确认合稿」：叠加或进入现有 AssembleSheet（审阅模式下自动勾选修订留痕版） */
  onProceedAssemble: (opts?: { trackChanges?: boolean }) => void
  /** 点「成品文件」：不关闭全文预览，将 AssembleSheet 叠加弹出在预览之上 */
  onOpenFiles?: () => void
  /** 当上层有叠加弹窗（如 AssembleSheet）打开时，暂停本层 Esc 与遮罩点击关闭 */
  suspended?: boolean
  /** 右键「跳转到对应节点」：关闭预览并定位选中节点 */
  onJumpToNode: (nodeId: string) => void
  /** 可选：旧版外部封面编辑回调（现已在预览上层内置封面编辑器，不再强制需要） */
  onEditCover?: () => void
  /** 就地保存或确认节点后通知主工作台刷新 */
  onRefresh: () => void
  /** 批注增删/状态切换后通知主工作台刷新顶栏「意见修订」未闭环计数 */
  onRevisionChanged?: () => void
  onClose: () => void
  /** 复用主界面已有的可视化表格编辑器弹窗 */
  renderTableModal?: (opts: { initial: MdTable; isEdit: boolean; onApply: (t: MdTable) => void; onClose: () => void }) => unknown
}

type TableSliceBlock = {
  kind: 'table'
  rows: string[][]
  cells?: TableCellSpec[][]
  colAligns?: TableColAlign[]
  /** 显式列宽（cm）与最小行高（pt） */
  colWidths?: number[]
  rowHeights?: Array<number | null>
  /** 估算列宽百分比（与 <colgroup> 1:1 同步，消除估算与渲染列宽偏差） */
  colWidthPcts?: string[]
  header?: boolean
  caption?: string
  captionLabel?: string
  continued?: boolean
  sourceNodeId?: string
  sourceTitle?: string
  sourceBlockIdx?: number
  captionSourceBlockIdx?: number
  /** 跨页续表切片的数据行起始下标（0 表示首片或未拆页；>=1 表示该续片第 1 条数据行对应原表第 sliceRowOffset 行） */
  sliceRowOffset?: number
}

type BodyRenderItem =
  | (Extract<DocPreviewBlock, { kind: 'heading' }> & { isNodeHeading?: boolean })
  | (Extract<DocPreviewBlock, { kind: 'para' }> & { continued?: boolean; splitBottom?: boolean; paraCharOffset?: number })
  | (Extract<DocPreviewBlock, { kind: 'image' }> & { captionLabel?: string; captionSourceBlockIdx?: number })
  | TableSliceBlock
  | { kind: 'pagebreak'; sourceNodeId?: string; sourceTitle?: string; sourceBlockIdx?: number }
  | { kind: 'orientation'; orientation: 'portrait' | 'landscape'; sourceNodeId?: string; sourceTitle?: string; sourceBlockIdx?: number }
  | { kind: 'emptyHint'; sourceNodeId: string; sourceTitle?: string }

interface CoverPage {
  kind: 'cover'
  pageNum: number
  orientation: 'portrait' | 'landscape'
  lines: CoverPreviewLineLite[]
}

interface TocEntry {
  id: string
  level: number
  title: string
  headingNum: string
  pageNum: number
  targetPage?: number
}

interface TocPage {
  kind: 'toc'
  tocKind?: 'main' | 'lof' | 'lot'
  pageNum: number
  /** 目录节内从 0 起的页序号（跨目录/图目录/表目录连续编号） */
  tocSecIdx: number
  title: string
  entries: TocEntry[]
  isFirst: boolean
}

interface BodyPage {
  kind: 'body'
  pageNum: number
  bodyPageNum: number
  paperSize?: 'A3' | 'A4'
  orientation?: 'portrait' | 'landscape'
  standaloneImage?: boolean
  breakKind?: 'pagebreak' | 'orientation' | 'auto-chapter' | 'flow'
  breakNodeId?: string
  breakDirectiveOrdinal?: number
  items: BodyRenderItem[]
}

type SimPage = CoverPage | TocPage | BodyPage

interface BodyLineMetrics {
  fontSizePt: number
  fontSizePx: number
  lineHeightCss: string
  lineHeightPx: number
  beforePt: number
  afterPt: number
  beforePx: number
  afterPx: number
  firstIndentChars: number
}

/**
 * 统一正文行距与段距换算口径（渲染 .sw-ap-p 与分页估算共用，100% 一致）：
 *  - 固定行距（linePt，来自母版 w:lineRule="exact"|"atLeast"）：直接使用 `<N>pt`；
 *  - 倍行距（auto）：复用封面同款 Word 宋体/黑体单倍行高系数 1.29（line * 1.29）；
 *  - 段前/段后距（before/after pt）：同步换算为 px 与 CSS pt。
 */
function resolveBodyLineMetrics(body: DocStyle): BodyLineMetrics {
  const fontSizePt = body.size ?? 12
  const fontSizePx = fontSizePt * PT_PX
  const isFixed = body.linePt != null && Number.isFinite(body.linePt) && body.linePt > 0
    && (body.lineRule === 'exact' || body.lineRule === 'atLeast' || body.lineRule == null)
  const lineMult = body.line ?? 1.5
  const cssMult = coverWordLineHeight(lineMult)
  const lineHeightCss = isFixed ? String(body.linePt) + 'pt' : String(cssMult)
  const lineHeightPx = isFixed ? (body.linePt! * PT_PX) : (fontSizePx * cssMult)
  const beforePt = body.before != null && Number.isFinite(body.before) ? Math.max(0, body.before) : 0
  const afterPt = body.after != null && Number.isFinite(body.after) ? Math.max(0, body.after) : 4.5
  const beforePx = beforePt * PT_PX
  const afterPx = afterPt * PT_PX
  const firstIndentChars = body.firstLineIndent != null && Number.isFinite(body.firstLineIndent)
    ? Math.max(0, body.firstLineIndent)
    : 0
  return {
    fontSizePt, fontSizePx, lineHeightCss, lineHeightPx,
    beforePt, afterPt, beforePx, afterPx, firstIndentChars,
  }
}

/** 合并生效格式的正文配置作为唯一真源（优先读取 docFormat.body，不以硬编码覆盖 0） */
function effectiveBodyStyleOf(specBody: DocStyle, docFormat: DocFormatRecord | null | undefined): DocStyle {
  if (docFormat == null) return specBody
  return {
    ...specBody,
    font: docFormat.body.font,
    westFont: docFormat.body.westFont,
    size: docFormat.body.size,
    ...(specBody.linePt == null ? { line: docFormat.body.lineSpacing ?? specBody.line } : {}),
    before: docFormat.body.spaceBefore ?? specBody.before,
    after: docFormat.body.spaceAfter ?? specBody.after,
    align: docFormat.body.align === 'both' ? 'justify' : (docFormat.body.align ?? specBody.align),
    firstLineIndent: docFormat.body.firstLineIndent ?? 0,
  }
}

/** 估算段落高度（px），与实际 CSS 行高、段前/段后距（考虑垂直 margin 折叠）完全一致 */
function estimateParaHeight(
  text: string,
  contentW: number,
  metrics: BodyLineMetrics,
  firstIndentChars = metrics.firstIndentChars,
  continued = false,
  splitBottom = false,
): number {
  const totalLines = estimateParaLines(text, contentW, metrics.fontSizePx, firstIndentChars)
  const topPx = continued ? 0 : metrics.beforePx
  const botPx = splitBottom ? 0 : metrics.afterPx
  const verticalGap = Math.max(topPx, botPx)
  return Math.ceil(totalLines * metrics.lineHeightPx + verticalGap)
}

/** 统一正文页边距（套壳母版或带封面且仍为旧默认 3.17cm 时对齐 2.50cm 左右边距） */
function resolveBodyMargins(spec: DocPreviewSpec): { mTop: number; mBot: number; mLeft: number; mRight: number } {
  const topCm = spec.page.margins.top ?? 2.54
  const botCm = spec.page.margins.bottom ?? 2.54
  let leftCm = spec.page.margins.left ?? 2.5
  let rightCm = spec.page.margins.right ?? 2.5
  const isLegacyDefaultLR = Math.abs(leftCm - 3.17) < 0.05 && Math.abs(rightCm - 3.17) < 0.05
  if (isLegacyDefaultLR && (spec.isTemplateShell === true || spec.cover.enabled)) {
    leftCm = 2.5
    rightCm = 2.5
  }
  return {
    mTop: Math.round(topCm * CM_PX),
    mBot: Math.round(botCm * CM_PX),
    mLeft: Math.round(leftCm * CM_PX),
    mRight: Math.round(rightCm * CM_PX),
  }
}

function visualTextWeight(raw: string): number {
  const clean = String(raw ?? '').replace(/\*\*|〖\/?粗〗|【\/?粗】/g, '')
  let maxSeg = 0
  for (const part of clean.split('\n')) {
    let w = 0
    for (let i = 0; i < part.length; i += 1) w += part.charCodeAt(i) > 255 ? 1 : 0.52
    if (w > maxSeg) maxSeg = w
  }
  return maxSeg
}

/** 按整张表各列文本 90 分位宽度动态分配列宽（px），短列紧凑、长描述列自然获得 ~45%–52% 宽度 */
function estimateTableColWidths(rows: string[][], contentW: number, fontSizePx: number): number[] {
  const cols = Math.max(1, rows.reduce((m, r) => Math.max(m, r.length), 0))
  const minW: number[] = []
  const score: number[] = []
  for (let c = 0; c < cols; c += 1) {
    const weights: number[] = []
    for (let r = 0; r < rows.length; r += 1) {
      const cell = rows[r]?.[c] ?? ''
      if (cell === '【合并左】' || cell === '【合并上】') continue
      weights.push(visualTextWeight(cell))
    }
    weights.sort((a, b) => a - b)
    const p90 = weights.length > 0 ? weights[Math.min(weights.length - 1, Math.floor(weights.length * 0.9))] : 2
    const headW = visualTextWeight(rows[0]?.[c] ?? '')
    const baseMin = Math.max(28, Math.min(44, Math.ceil(Math.min(headW, 3) * fontSizePx) + 10))
    minW.push(baseMin)
    score.push(Math.pow(Math.max(1.2, p90), 0.95))
  }
  const sumMin = minW.reduce((s, x) => s + x, 0)
  if (sumMin >= contentW) {
    const scale = contentW / sumMin
    return minW.map((w) => Math.max(24, w * scale))
  }
  const extra = contentW - sumMin
  const sumScore = score.reduce((s, x) => s + x, 0)
  return minW.map((w, i) => w + extra * (score[i] / sumScore))
}

function toColWidthPcts(colW: number[]): string[] {
  const total = colW.reduce((s, x) => s + x, 0)
  if (total <= 0) return colW.map(() => (100 / Math.max(1, colW.length)).toFixed(2) + '%')
  return colW.map((w) => ((w / total) * 100).toFixed(2) + '%')
}

/** 估算表格单行高度（px），按动态列宽与 CSS font-size:10pt / line-height:1.32 / padding:3px 5px 对齐，并将纵向合并单元格高度按跨行数分摊 */
function estimateTableRowHeight(
  row: string[],
  colWidths: number[],
  fontSizePx: number,
  cells?: TableCellSpec[][],
  rowIdx?: number,
): number {
  const cols = Math.max(1, colWidths.length)
  const cellRow = cells != null && rowIdx != null ? cells[rowIdx] : undefined
  let maxLines = 1
  for (let ci = 0; ci < cols; ci += 1) {
    const specCell = cellRow?.[ci]
    if (specCell?.merged === true || specCell?.vmerge === 'continue') continue
    const span = Math.max(1, Number(specCell?.colspan) || 1)
    let spanW = 0
    for (let k = 0; k < span && ci + k < cols; k += 1) spanW += colWidths[ci + k]
    const innerW = Math.max(20, spanW - 11)
    const charsPerLine = Math.max(2, Math.floor(innerW / (fontSizePx * 0.96)))
    const clean = String(specCell?.text ?? row[ci] ?? '').replace(/\*\*|〖\/?粗〗|【\/?粗】/g, '')
    let lines = 0
    for (const part of clean.split('\n')) {
      let w = 0
      for (let i = 0; i < part.length; i += 1) w += part.charCodeAt(i) > 255 ? 1 : 0.52
      lines += Math.max(1, Math.ceil(w / charsPerLine))
    }
    if (specCell?.vmerge === 'restart' && cells != null && rowIdx != null) {
      let rowSpan = 1
      while (cells[rowIdx + rowSpan]?.[ci]?.vmerge === 'continue') rowSpan += 1
      if (rowSpan > 1) lines = Math.ceil(lines / rowSpan)
    }
    if (lines > maxLines) maxLines = lines
  }
  return Math.ceil(maxLines * (fontSizePx * 1.32)) + 7
}

/** 切分跨页表格时修正续页首行的纵向合并标记（把孤立 continue 提升为 restart） */
function sliceTableCells(
  cells: TableCellSpec[][] | undefined,
  rows: string[][],
  startIdx: number,
  endIdx: number,
): { rows: string[][]; cells?: TableCellSpec[][] } {
  const headRow = rows[0] ?? []
  const slicedRows = [headRow, ...rows.slice(startIdx, endIdx)]
  if (cells == null || cells.length === 0) return { rows: slicedRows }
  const headCells = cells[0].map((c) => ({ ...c }))
  const bodyCells = cells.slice(startIdx, endIdx).map((r) => r.map((c) => ({ ...c })))
  // 若续页第一条数据行存在 vmerge === 'continue'，向上溯源找到最近 restart 的文字并提升为 restart
  if (bodyCells.length > 0 && startIdx > 1) {
    const first = bodyCells[0]
    for (let c = 0; c < first.length; c += 1) {
      if (first[c]?.vmerge === 'continue') {
        let topText = ''
        for (let r = startIdx - 1; r >= 1; r -= 1) {
          const prev = cells[r]?.[c]
          if (prev != null && prev.vmerge !== 'continue' && prev.text !== '') {
            topText = prev.text
            break
          }
        }
        first[c] = { ...first[c], vmerge: 'restart', text: topText }
      }
    }
  }
  return { rows: slicedRows, cells: [headCells, ...bodyCells] }
}

/**
 * 根据鼠标点击视口坐标计算目标静态文本容器内的精确字符偏移（切换为 contentEditable 前同步调用）。
 * 兼容 Chromium/WebKit `caretRangeFromPoint` 与 Firefox `caretPositionFromPoint`。
 */
function computeCaretOffsetFromPoint(containerEl: HTMLElement, clientX: number, clientY: number): number | null {
  if (typeof document === 'undefined') return null
  try {
    let range: Range | null = null
    const docAny = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    }
    if (typeof docAny.caretRangeFromPoint === 'function') {
      range = docAny.caretRangeFromPoint(clientX, clientY)
    } else if (typeof docAny.caretPositionFromPoint === 'function') {
      const pos = docAny.caretPositionFromPoint(clientX, clientY)
      if (pos != null && pos.offsetNode != null) {
        range = document.createRange()
        range.setStart(pos.offsetNode, pos.offset)
        range.collapse(true)
      }
    }
    if (range == null || !containerEl.contains(range.startContainer)) return null
    const pre = document.createRange()
    pre.setStart(containerEl, 0)
    pre.setEnd(range.startContainer, range.startOffset)
    return pre.toString().length
  } catch {
    return null
  }
}

/** 将预览 DocSpec 切分为仿真 A4 纸页（封面页 / 目录页 / 正文页，支持杜绝孤儿标题 keepNext 与超长表跨页重复表头） */
export function paginateDocPreview(
  spec: DocPreviewSpec,
  tocItems: DocPreviewTocItem[],
  nodeStates: Record<string, DocPreviewNodeState>,
  coverPreviewLines: CoverPreviewLineLite[],
  dir: string,
  format?: DocFormatRecord | null,
): { pages: SimPage[]; pageByNodeId: Map<string, number> } {
  const { mTop, mBot, mLeft, mRight } = resolveBodyMargins(spec)
  let curOrientation: 'portrait' | 'landscape' = 'portrait'
  const getContentW = (): number => Math.max(320, (curOrientation === 'landscape' ? A4_H : A4_W) - mLeft - mRight)
  const getContentH = (): number => Math.max(480, (curOrientation === 'landscape' ? A4_W : A4_H) - mTop - mBot - 16)
  let contentW = getContentW()
  let contentH = getContentH()

  const bodyMetrics = resolveBodyLineMetrics(effectiveBodyStyleOf(spec.styles.body, format))
  const tblFontPx = (spec.styles.tableText?.size ?? 10) * PT_PX
  const headingStyleByLv = new Map<number, DocHeadingStyle>()
  for (const hs of spec.styles.heading) headingStyleByLv.set(hs.level, hs)

  // 1. 封面页（与封面管理 CoverPageCard 100% 同一套分页与方向拆分口径）
  const coverPages: CoverPage[] = []
  if (spec.cover.enabled) {
    const rawCover = coverPreviewLines.length > 0
      ? coverPreviewLines
      : fallbackCoverLinesFromSpec(spec.cover.lines, dir)
    if (rawCover.length > 0) {
      for (const cp of splitCoverPreviewPages(rawCover)) {
        coverPages.push({ kind: 'cover', pageNum: 0, orientation: cp.orientation, lines: cp.lines })
      }
    }
  }

  // 2. 预处理正文块（加图表编号 + 空节提示）
  const flatItems: BodyRenderItem[] = []
  let chapterIdx = 0
  let tblSeq = 0
  let figSeq = 0
  let tblChapSeq = 0
  let figChapSeq = 0
  const byChapter = spec.captionNumbering !== 'seq'
  const seenNodeHeading = new Set<string>()

  for (let i = 0; i < spec.blocks.length; i += 1) {
    const b = spec.blocks[i]
    if (b.kind === 'heading') {
      if (b.level === 1) {
        chapterIdx += 1
        tblChapSeq = 0
        figChapSeq = 0
      }
      const isNodeHeading = b.sourceNodeId != null && b.anchorId == null && !seenNodeHeading.has(b.sourceNodeId)
      if (isNodeHeading && b.sourceNodeId != null) seenNodeHeading.add(b.sourceNodeId)
      flatItems.push({ ...b, isNodeHeading })
      // 若该节是任务节点且暂无正文（且草稿未投射新正文），紧随标题后显示轻提示
      if (isNodeHeading && b.sourceNodeId != null) {
        const st = nodeStates[b.sourceNodeId]
        const nextBlk = spec.blocks[i + 1]
        const hasProjectedBody = nextBlk != null && nextBlk.sourceNodeId === b.sourceNodeId
        if (st != null && st.kind === 'task' && !st.hasOutput && !hasProjectedBody) {
          flatItems.push({ kind: 'emptyHint', sourceNodeId: b.sourceNodeId, sourceTitle: b.sourceTitle })
        }
      }
      continue
    }
    if (b.kind === 'table') {
      const capText = b.caption != null ? b.caption.trim() : ''
      let captionLabel: string | undefined
      if (capText !== '') {
        tblSeq += 1
        tblChapSeq += 1
        const numLabel = byChapter
          ? '表 ' + String(Math.max(1, chapterIdx)) + '-' + String(tblChapSeq)
          : '表 ' + String(tblSeq)
        captionLabel = numLabel + ' ' + capText
      }
      const capIdx = (b as { captionSourceBlockIdx?: number }).captionSourceBlockIdx
      flatItems.push({
        kind: 'table',
        rows: b.rows,
        cells: b.cells,
        colAligns: b.colAligns,
        ...(b.colWidths != null ? { colWidths: b.colWidths } : {}),
        ...(b.rowHeights != null ? { rowHeights: b.rowHeights } : {}),
        header: b.header,
        caption: b.caption,
        captionLabel,
        sourceNodeId: b.sourceNodeId,
        sourceTitle: b.sourceTitle,
        ...(b.sourceBlockIdx != null ? { sourceBlockIdx: b.sourceBlockIdx } : {}),
        ...(capIdx != null ? { captionSourceBlockIdx: capIdx } : {}),
        sliceRowOffset: 0,
      })
      continue
    }
    if (b.kind === 'image') {
      const capText = b.caption != null ? b.caption.trim() : ''
      let captionLabel: string | undefined
      if (capText !== '') {
        figSeq += 1
        figChapSeq += 1
        const numLabel = byChapter
          ? '图 ' + String(Math.max(1, chapterIdx)) + '-' + String(figChapSeq)
          : '图 ' + String(figSeq)
        captionLabel = numLabel + ' ' + capText
      }
      flatItems.push({ ...b, captionLabel })
      continue
    }
    flatItems.push(b)
  }

  // 3. 正文装箱分页（含强制换页、杜绝孤儿标题 keepNext 与超长表自动拆页重复表头）
  const bodyPages: BodyPage[] = []
  let curItems: BodyRenderItem[] = []
  let curY = 0
  const directiveOrdinalByNode = new Map<string, number>()
  let pendingBreak: {
    kind: 'pagebreak' | 'orientation' | 'auto-chapter' | 'flow'
    nodeId?: string
    ordinal?: number
  } | null = null
  const hasVisibleBodyContent = (items: BodyRenderItem[]): boolean => items.some((it) => {
    if (it.kind === 'para') return it.text.trim() !== ''
    if (it.kind === 'heading') return it.text.trim() !== '' || (it.headingNum != null && it.headingNum !== '')
    if (it.kind === 'table') return it.rows.length > 0
    return true
  })

  const flushBodyPage = (): void => {
    if (curItems.length === 0 || !hasVisibleBodyContent(curItems)) {
      curItems = []
      curY = 0
      return
    }
    bodyPages.push({
      kind: 'body',
      pageNum: 0,
      bodyPageNum: bodyPages.length + 1,
      orientation: curOrientation,
      ...(pendingBreak != null
        ? {
          breakKind: pendingBreak.kind,
          ...(pendingBreak.nodeId != null && pendingBreak.nodeId !== '' ? { breakNodeId: pendingBreak.nodeId } : {}),
          ...(pendingBreak.ordinal != null ? { breakDirectiveOrdinal: pendingBreak.ordinal } : {}),
        }
        : {}),
      items: curItems,
    })
    pendingBreak = { kind: 'flow' }
    curItems = []
    curY = 0
  }

  const estimateHeadingH = (item: Extract<BodyRenderItem, { kind: 'heading' }>): number => {
    const hs = headingStyleByLv.get(item.level)
    const sizePx = (hs?.size ?? 12) * PT_PX
    const beforePx = (hs?.before ?? 8) * PT_PX
    const afterPx = (hs?.after ?? 4) * PT_PX
    const fullText = (item.headingNum != null && item.headingNum !== '' ? item.headingNum + ' ' : '') + item.text
    const lines = Math.max(1, Math.ceil((fullText.length * sizePx * 0.96) / contentW))
    return Math.ceil(lines * sizePx * 1.45 + beforePx + afterPx)
  }

  const estimateImageH = (item: Extract<BodyRenderItem, { kind: 'image' }>): number => {
    const imgFmt = resolveFormatImageStyle(format?.image, { landscape: curOrientation === 'landscape' })
    const figW = Math.round(contentW * (imgFmt.widthPct / 100))
    const imgH = Math.min(imgFmt.maxHeightPx, Math.round(figW * 0.65))
    return Math.min(contentH - 20, imgH + (item.captionLabel != null ? 24 : 0) + 20)
  }

  /** 计算紧随整串连续标题后的首个内容块“最小起页高度”（至少 2 行正文，或表头 + 2 行数据） */
  const estimateFirstContentMinH = (nxt: BodyRenderItem | undefined): number => {
    if (nxt == null) return 0
    if (nxt.kind === 'heading') return 0
    if (nxt.kind === 'emptyHint') return 28
    if (nxt.kind === 'para') {
      const fullH = estimateParaHeight(nxt.text, contentW, bodyMetrics, bodyMetrics.firstIndentChars, false, false)
      const twoLineH = Math.ceil(bodyMetrics.beforePx + bodyMetrics.lineHeightPx * 2)
      return Math.min(fullH, twoLineH)
    }
    if (nxt.kind === 'image') return estimateImageH(nxt)
    if (nxt.kind === 'table') {
      const capH = nxt.captionLabel != null ? 22 : 0
      const colW = estimateTableColWidths(nxt.rows, contentW, tblFontPx)
      const hH = estimateTableRowHeight(nxt.rows[0] ?? [], colW, tblFontPx, nxt.cells, 0)
      const r1 = nxt.rows[1] != null ? estimateTableRowHeight(nxt.rows[1], colW, tblFontPx, nxt.cells, 1) : 0
      const r2 = nxt.rows[2] != null ? estimateTableRowHeight(nxt.rows[2], colW, tblFontPx, nxt.cells, 2) : 0
      return capH + hH + r1 + r2 + 16
    }
    return 0
  }

  let seenChapterCount = 0
  const h1PageBreakDefault = format?.headings?.[0]?.pageBreakBefore ?? headingStyleByLv.get(1)?.pageBreakBefore ?? true

  for (let idx = 0; idx < flatItems.length; idx += 1) {
    const item = flatItems[idx]
    if (item.kind === 'pagebreak') {
      const nid = item.sourceNodeId ?? ''
      const ord = nid !== '' ? (directiveOrdinalByNode.get(nid) ?? 0) : undefined
      if (nid !== '' && ord != null) directiveOrdinalByNode.set(nid, ord + 1)
      flushBodyPage()
      pendingBreak = { kind: 'pagebreak', ...(nid !== '' ? { nodeId: nid, ordinal: ord } : {}) }
      continue
    }
    if (item.kind === 'orientation') {
      const nid = item.sourceNodeId ?? ''
      const ord = nid !== '' ? (directiveOrdinalByNode.get(nid) ?? 0) : undefined
      if (nid !== '' && ord != null) directiveOrdinalByNode.set(nid, ord + 1)
      flushBodyPage()
      curOrientation = item.orientation
      contentW = getContentW()
      contentH = getContentH()
      pendingBreak = { kind: 'orientation', ...(nid !== '' ? { nodeId: nid, ordinal: ord } : {}) }
      continue
    }
    if (item.kind === 'heading') {
      // 链式标题 keepNext：循环合并整串连续多级标题 + 首个内容块最小起页高度，放不下则整串一起推入下一页
      let chainEnd = idx
      let chainH = estimateHeadingH(item)
      while (chainEnd + 1 < flatItems.length) {
        const nextIt = flatItems[chainEnd + 1]
        if (nextIt.kind !== 'heading') break
        const nextHs = headingStyleByLv.get(nextIt.level)
        if (nextHs?.pageBreakBefore === true || (nextIt.level === 1 && h1PageBreakDefault)) break
        chainEnd += 1
        chainH += estimateHeadingH(nextIt)
      }
      const firstHs = headingStyleByLv.get(item.level)
      const isChapterBreak = item.level === 1 && seenChapterCount >= 1 && h1PageBreakDefault
      const forceBreak = (firstHs?.pageBreakBefore === true || isChapterBreak) && curItems.length > 0
      const followNeed = estimateFirstContentMinH(flatItems[chainEnd + 1])
      const keepNextBreak = curItems.length > 0 && curY + chainH + followNeed > contentH
      if (forceBreak || keepNextBreak) {
        flushBodyPage()
        if (isChapterBreak) pendingBreak = { kind: 'auto-chapter' }
      }
      for (let k = idx; k <= chainEnd; k += 1) {
        const hIt = flatItems[k] as Extract<BodyRenderItem, { kind: 'heading' }>
        if (hIt.level === 1) seenChapterCount += 1
        curItems.push(hIt)
        curY += estimateHeadingH(hIt)
      }
      idx = chainEnd
      continue
    }
    if (item.kind === 'emptyHint') {
      const hEst = 28
      if (curItems.length > 0 && curY + hEst > contentH) flushBodyPage()
      curItems.push(item)
      curY += hEst
      continue
    }
    if (item.kind === 'para') {
      if (item.text.trim() === '') continue
      // 长段落跨页自然折断（孤行控制：本页剩余 >= 2 行且续段 >= 2 行，绝不截断成对加粗标记）
      let remText = item.text
      let isContinued = false
      let charOffsetAcc = 0
      let guard = 0
      while (remText.trim() !== '' && guard < 30) {
        guard += 1
        const curIndent = isContinued ? 0 : bodyMetrics.firstIndentChars
        const hEst = estimateParaHeight(remText, contentW, bodyMetrics, curIndent, isContinued, false)
        if (curY + hEst <= contentH) {
          curItems.push({ ...item, text: remText, ...(isContinued ? { continued: true, paraCharOffset: charOffsetAcc } : { paraCharOffset: 0 }) })
          curY += hEst
          break
        }
        const topGap = isContinued ? 0 : bodyMetrics.beforePx
        const availForLines = contentH - curY - topGap
        const maxLines = Math.floor(availForLines / bodyMetrics.lineHeightPx)
        if (maxLines >= 2) {
          const split = splitParaAtLines(remText, maxLines, contentW, bodyMetrics.fontSizePx, curIndent)
          if (split != null) {
            const firstH = estimateParaHeight(split.first, contentW, bodyMetrics, curIndent, isContinued, true)
            curItems.push({
              ...item,
              text: split.first,
              ...(isContinued ? { continued: true } : {}),
              paraCharOffset: charOffsetAcc,
              splitBottom: true,
            })
            curY += firstH
            flushBodyPage()
            charOffsetAcc += stripInlineFormatMd(split.first).length
            remText = split.rest
            isContinued = true
            continue
          }
        }
        if (curItems.length > 0) {
          flushBodyPage()
          continue
        }
        curItems.push({ ...item, text: remText, ...(isContinued ? { continued: true, paraCharOffset: charOffsetAcc } : { paraCharOffset: 0 }) })
        curY += Math.min(hEst, contentH)
        break
      }
      continue
    }
    if (item.kind === 'image') {
      const matchedRule = matchImagePageRule(item.caption, item.path, format?.image?.pageRules)
      if (matchedRule != null && matchedRule.ownPage !== false) {
        flushBodyPage()
        bodyPages.push({
          kind: 'body',
          pageNum: 0,
          bodyPageNum: bodyPages.length + 1,
          paperSize: matchedRule.size,
          orientation: matchedRule.orientation,
          standaloneImage: true,
          items: [item],
        })
        pendingBreak = { kind: 'flow' }
        continue
      }
      const hEst = estimateImageH(item)
      if (curItems.length > 0 && curY + hEst > contentH) flushBodyPage()
      curItems.push(item)
      curY += hEst
      continue
    }
    if (item.kind === 'table') {
      if (item.rows.length === 0) continue
      const capH = item.captionLabel != null ? 22 : 0
      const colW = estimateTableColWidths(item.rows, contentW, tblFontPx)
      const colWidthPcts = item.colWidths != null && item.colWidths.length >= colW.length
        ? (() => {
          const raw = item.colWidths!.slice(0, colW.length).map((w) => Math.max(0.5, w))
          const sum = raw.reduce((a, b) => a + b, 0)
          return sum > 0 ? raw.map((w) => ((w / sum) * 100).toFixed(2) + '%') : toColWidthPcts(colW)
        })()
        : toColWidthPcts(colW)
      const headerRow = item.rows[0] ?? []
      const headerH = estimateTableRowHeight(headerRow, colW, tblFontPx, item.cells, 0)
      const dataRows = item.rows.slice(1)
      const dataHeights = dataRows.map((r, ri) => estimateTableRowHeight(r, colW, tblFontPx, item.cells, ri + 1))
      const totalH = capH + headerH + dataHeights.reduce((s, x) => s + x, 0) + 16
      const sizedItem: TableSliceBlock = { ...item, colWidthPcts }

      if (curY + totalH <= contentH) {
        curItems.push(sizedItem)
        curY += totalH
        continue
      }
      // 短表（整表 <= 45% 页高且单页放得下）：若本页放不下则整体换页，保持紧凑完整
      const minStartNeed = capH + headerH + (dataHeights[0] ?? 24) + (dataHeights[1] ?? 0) + 16
      if (totalH <= contentH * 0.45 && curItems.length > 0) {
        flushBodyPage()
        curItems.push(sizedItem)
        curY += totalH
        continue
      }
      // 中长表：只要本页剩余空间放得下「题注 + 表头 + 至少 2 行」，就充分利用本页剩余空间并跨页续表，避免页尾出现大面积空白
      if (curItems.length > 0 && curY + minStartNeed > contentH) {
        flushBodyPage()
      }
      // 若换页后整表已经能一页放下，直接整表放入
      if (curY + totalH <= contentH) {
        curItems.push(sizedItem)
        curY += totalH
        continue
      }
      let rowStart = 1
      let isFirstChunk = true
      while (rowStart < item.rows.length || (isFirstChunk && item.rows.length <= 1)) {
        const chunkCapH = isFirstChunk ? capH : (item.captionLabel != null ? 20 : 0)
        const avail = contentH - curY - chunkCapH - headerH - 16
        let used = 0
        let rowEnd = rowStart
        while (rowEnd < item.rows.length) {
          const rh = dataHeights[rowEnd - 1] ?? 24
          if (rowEnd > rowStart && used + rh > avail) break
          used += rh
          rowEnd += 1
        }
        if (rowEnd === rowStart && rowStart < item.rows.length) rowEnd = rowStart + 1
        const sliced = sliceTableCells(item.cells, item.rows, rowStart, rowEnd)
        const slicedRowHeights = item.rowHeights != null
          ? [item.rowHeights[0] ?? null, ...item.rowHeights.slice(rowStart, rowEnd)]
          : undefined
        const chunk: TableSliceBlock = {
          kind: 'table',
          rows: sliced.rows,
          cells: sliced.cells,
          colAligns: item.colAligns,
          ...(item.colWidths != null ? { colWidths: item.colWidths } : {}),
          ...(slicedRowHeights != null ? { rowHeights: slicedRowHeights } : {}),
          colWidthPcts,
          header: item.header,
          caption: isFirstChunk ? item.caption : undefined,
          captionLabel: isFirstChunk ? item.captionLabel : (item.captionLabel != null ? item.captionLabel + '（续）' : undefined),
          continued: !isFirstChunk,
          sourceNodeId: item.sourceNodeId,
          sourceTitle: item.sourceTitle,
          ...(item.sourceBlockIdx != null ? { sourceBlockIdx: item.sourceBlockIdx } : {}),
          ...(isFirstChunk && item.captionSourceBlockIdx != null ? { captionSourceBlockIdx: item.captionSourceBlockIdx } : {}),
          sliceRowOffset: isFirstChunk ? 0 : rowStart,
        }
        curItems.push(chunk)
        curY += chunkCapH + headerH + used + 16
        rowStart = rowEnd
        isFirstChunk = false
        if (rowStart < item.rows.length) flushBodyPage()
        if (item.rows.length <= 1) break
      }
    }
  }
  flushBodyPage()

  // 4. 目录页 + 图目录页 + 表目录页（先估算页数再回填精确正文页码）
  const effTocEnabled = format?.toc?.enabled ?? spec.toc.enabled
  const effTocMaxLevel = format?.toc?.maxLevel ?? spec.toc.maxLevel ?? 3
  const effTocTitle = (format?.toc?.title != null && format.toc.title.trim() !== '') ? format.toc.title : (spec.toc.title || '目　录')
  const effLofTitle = (format?.toc?.listOfFiguresTitle != null && format.toc.listOfFiguresTitle.trim() !== '') ? format.toc.listOfFiguresTitle : '图目录'
  const effLotTitle = (format?.toc?.listOfTablesTitle != null && format.toc.listOfTablesTitle.trim() !== '') ? format.toc.listOfTablesTitle : '表目录'
  const tocCandidates = effTocEnabled
    ? tocItems.filter((t) => !t.isFigure && t.level <= effTocMaxLevel)
    : []
  const TOC_PER_PAGE = 26
  const tocPageCount = tocCandidates.length > 0 ? Math.ceil(tocCandidates.length / TOC_PER_PAGE) : 0

  const figEntriesRaw: Array<{ id: string; title: string; bodyPageNum: number }> = []
  const tblEntriesRaw: Array<{ id: string; title: string; bodyPageNum: number }> = []
  for (const bp of bodyPages) {
    for (let bi = 0; bi < bp.items.length; bi += 1) {
      const it = bp.items[bi]
      if (it.kind === 'image' && it.captionLabel != null && it.captionLabel.trim() !== '') {
        figEntriesRaw.push({ id: 'fig-' + String(bp.bodyPageNum) + '-' + String(bi), title: it.captionLabel.trim(), bodyPageNum: bp.bodyPageNum })
      } else if (it.kind === 'table' && it.continued !== true && it.captionLabel != null && it.captionLabel.trim() !== '') {
        tblEntriesRaw.push({ id: 'tbl-' + String(bp.bodyPageNum) + '-' + String(bi), title: it.captionLabel.trim(), bodyPageNum: bp.bodyPageNum })
      }
    }
  }
  const wantLof = format?.toc?.listOfFigures === true && figEntriesRaw.length > 0
  const wantLot = format?.toc?.listOfTables === true && tblEntriesRaw.length > 0
  const lofPageCount = wantLof ? Math.ceil(figEntriesRaw.length / TOC_PER_PAGE) : 0
  const lotPageCount = wantLot ? Math.ceil(tblEntriesRaw.length / TOC_PER_PAGE) : 0

  const pages: SimPage[] = []
  for (const cp of coverPages) {
    cp.pageNum = pages.length + 1
    pages.push(cp)
  }

  let tocSecCursor = 0
  const tocStartIdx = pages.length
  for (let p = 0; p < tocPageCount; p += 1) {
    pages.push({
      kind: 'toc',
      tocKind: 'main',
      pageNum: pages.length + 1,
      tocSecIdx: tocSecCursor++,
      title: effTocTitle,
      entries: [],
      isFirst: p === 0,
    })
  }
  const lofStartIdx = pages.length
  for (let p = 0; p < lofPageCount; p += 1) {
    pages.push({
      kind: 'toc',
      tocKind: 'lof',
      pageNum: pages.length + 1,
      tocSecIdx: tocSecCursor++,
      title: effLofTitle,
      entries: [],
      isFirst: p === 0,
    })
  }
  const lotStartIdx = pages.length
  for (let p = 0; p < lotPageCount; p += 1) {
    pages.push({
      kind: 'toc',
      tocKind: 'lot',
      pageNum: pages.length + 1,
      tocSecIdx: tocSecCursor++,
      title: effLotTitle,
      entries: [],
      isFirst: p === 0,
    })
  }

  const pageByNodeId = new Map<string, number>()
  for (const bp of bodyPages) {
    bp.pageNum = pages.length + 1
    pages.push(bp)
    for (const it of bp.items) {
      if (it.kind === 'heading' && it.anchorId != null && !pageByNodeId.has(it.anchorId)) {
        pageByNodeId.set(it.anchorId, bp.pageNum)
      }
      if (it.sourceNodeId != null && !pageByNodeId.has(it.sourceNodeId)) {
        pageByNodeId.set(it.sourceNodeId, bp.pageNum)
      }
    }
  }

  // 回填目录页、图目录页、表目录页条目与页码
  const bodyOffset = coverPages.length + tocPageCount + lofPageCount + lotPageCount
  if (tocPageCount > 0) {
    for (let p = 0; p < tocPageCount; p += 1) {
      const slice = tocCandidates.slice(p * TOC_PER_PAGE, (p + 1) * TOC_PER_PAGE)
      const tocPage = pages[tocStartIdx + p] as TocPage
      tocPage.entries = slice.map((t) => {
        const absP = pageByNodeId.get(t.id) ?? (bodyOffset + 1)
        return {
          id: t.id,
          level: t.level,
          title: t.title,
          headingNum: t.headingNum,
          pageNum: Math.max(1, absP - bodyOffset),
        }
      })
    }
  }
  if (lofPageCount > 0) {
    for (let p = 0; p < lofPageCount; p += 1) {
      const slice = figEntriesRaw.slice(p * TOC_PER_PAGE, (p + 1) * TOC_PER_PAGE)
      const lofPage = pages[lofStartIdx + p] as TocPage
      lofPage.entries = slice.map((f) => ({
        id: f.id,
        level: 1,
        title: f.title,
        headingNum: '',
        pageNum: f.bodyPageNum,
        targetPage: bodyOffset + f.bodyPageNum,
      }))
    }
  }
  if (lotPageCount > 0) {
    for (let p = 0; p < lotPageCount; p += 1) {
      const slice = tblEntriesRaw.slice(p * TOC_PER_PAGE, (p + 1) * TOC_PER_PAGE)
      const lotPage = pages[lotStartIdx + p] as TocPage
      lotPage.entries = slice.map((t) => ({
        id: t.id,
        level: 1,
        title: t.title,
        headingNum: '',
        pageNum: t.bodyPageNum,
        targetPage: bodyOffset + t.bodyPageNum,
      }))
    }
  }

  return { pages, pageByNodeId }
}

/**
 * 渲染合并单元格表格（正文表）。
 *
 * 2026-12-03（方案 A）：边框/表头底纹/对齐/行距统一走 `doc-render.ts` 的 `tableBorderStylesOf`，
 * 与「格式管理 A4 预览」「节点正文预览」同一口径；传入 `tblFormat`（当前生效格式的 table 配置）时，
 * 表头底纹、表头加粗/对齐、表体对齐、表内字体/字号/行距都按格式渲染，否则退回 spec.styles.tableText。
 */
function renderRichWithFindMarks(
  text: string,
  query: string,
  caseSensitive: boolean,
  activeOccIdx: number | null,
  keyPrefix: string,
): unknown {
  if (query === '' || text === '') return renderInlineRich(text)
  const hay = caseSensitive ? text : text.toLowerCase()
  const needle = caseSensitive ? query : query.toLowerCase()
  let first = hay.indexOf(needle)
  if (first < 0) return renderInlineRich(text)
  const nodes: unknown[] = []
  let pos = 0
  let occ = 0
  while (first >= 0) {
    if (first > pos) {
      nodes.push(h('span', { key: keyPrefix + '-t' + String(occ) }, renderInlineRich(text.slice(pos, first))))
    }
    const matched = text.slice(first, first + needle.length)
    nodes.push(h('mark', {
      key: keyPrefix + '-m' + String(occ),
      className: 'sw-ap-mark' + (activeOccIdx === occ ? ' cur' : ''),
    }, matched))
    occ += 1
    pos = first + needle.length
    first = hay.indexOf(needle, pos)
  }
  if (pos < text.length) {
    nodes.push(h('span', { key: keyPrefix + '-tail' }, renderInlineRich(text.slice(pos))))
  }
  return nodes
}

function findPolishMatchRange(rawMd: string, needle: string): [number, number] | null {
  const cleanNeedle = needle.trim()
  if (cleanNeedle === '' || rawMd === '') return null
  const direct = rawMd.indexOf(cleanNeedle)
  if (direct >= 0) return [direct, direct + cleanNeedle.length]
  let clean = ''
  const map: number[] = []
  let i = 0
  while (i < rawMd.length) {
    if (rawMd.startsWith('〖粗〗', i) || rawMd.startsWith('【粗】', i)) { i += 3; continue }
    if (rawMd.startsWith('〖/粗〗', i) || rawMd.startsWith('【/粗】', i)) { i += 4; continue }
    if (rawMd.startsWith('**', i) || rawMd.startsWith('~~', i) || rawMd.startsWith('__', i)) { i += 2; continue }
    if (rawMd.startsWith('<u>', i)) { i += 3; continue }
    if (rawMd.startsWith('</u>', i)) { i += 4; continue }
    if (rawMd[i] === '*') { i += 1; continue }
    clean += rawMd[i]
    map.push(i)
    i += 1
  }
  const hit = clean.indexOf(cleanNeedle)
  if (hit < 0 || hit + cleanNeedle.length - 1 >= map.length) return null
  return [map[hit], map[hit + cleanNeedle.length - 1] + 1]
}

function renderRichWithPolishLock(
  text: string,
  polishSelected: string,
  busy: boolean,
  keyPrefix: string,
  fallback: (t: string) => unknown,
): unknown {
  const range = findPolishMatchRange(text, polishSelected)
  if (range == null) return fallback(text)
  const [s, e] = range
  const nodes: unknown[] = []
  if (s > 0) nodes.push(h('span', { key: keyPrefix + '-ppre' }, fallback(text.slice(0, s))))
  nodes.push(
    h('mark', {
      key: keyPrefix + '-plock',
      className: 'sw-polish-lock' + (busy ? ' is-busy' : ''),
    },
      renderInlineRich(text.slice(s, e)),
      busy ? h('span', { className: 'sw-polish-lock-tag' }, h('span', { className: 'sw-spin' }), '润色中') : null,
    ),
  )
  if (e < text.length) nodes.push(h('span', { key: keyPrefix + '-ppost' }, fallback(text.slice(e))))
  return nodes
}

/** 只读预览态下为含 anchorQuote（>=4字）的未处理批注注入温和下划线高亮 <mark>（编辑态绝不调用） */
function renderRichWithCommentAnchors(
  text: string,
  nodeId: string,
  comments: readonly ProjectCommentView[],
  pulseKey: string,
  keyPrefix: string,
  onClickAnchor: (nodeId: string, commentKey: string) => void,
): unknown {
  if (text === '' || comments.length === 0) return renderInlineRich(text)
  const spans: Array<{ start: number; end: number; key: string; title: string }> = []
  for (const c of comments) {
    const q = c.anchorQuote.trim()
    if (q.length < 4) continue
    const range = findPolishMatchRange(text, q)
    if (range == null) continue
    const [start, end] = range
    if (end <= start) continue
    if (spans.some((s) => !(end <= s.start || start >= s.end))) continue
    const cmtKey = c.roundId + ':' + c.itemId
    const prefix = c.author !== '' ? c.author + '：' : ''
    spans.push({ start, end, key: cmtKey, title: prefix + c.text })
  }
  if (spans.length === 0) return renderInlineRich(text)
  spans.sort((a, b) => a.start - b.start)
  const nodes: unknown[] = []
  let cur = 0
  for (let i = 0; i < spans.length; i += 1) {
    const sp = spans[i]
    if (sp.start > cur) {
      nodes.push(h('span', { key: keyPrefix + '-t-' + String(i) }, renderInlineRich(text.slice(cur, sp.start))))
    }
    const isPulse = pulseKey === sp.key
    nodes.push(h('mark', {
      key: keyPrefix + '-cm-' + String(i),
      className: 'sw-ap-cmt-anchor' + (isPulse ? ' pulse' : ''),
      'data-cmt-id': sp.key,
      title: sp.title,
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        onClickAnchor(nodeId, sp.key)
      },
    }, renderInlineRich(text.slice(sp.start, sp.end))))
    cur = sp.end
  }
  if (cur < text.length) {
    nodes.push(h('span', { key: keyPrefix + '-tail' }, renderInlineRich(text.slice(cur))))
  }
  return nodes
}

interface PreviewFindHit {
  pageNum: number
  nodeId: string
  blockIdx: number
  occInBlock: number
  cellKey?: string
  /** 节点主标题（非正文草稿内） */
  isNodeHeading?: boolean
  /** SVG 图内文字或非正文内容 */
  isSvgText?: boolean
  /** 所在块/单元格的可见文本（用于单处替换上下文定位） */
  blockText?: string
  /** 该命中在所属节点正文中的 0-based 顺序号（不含节点主标题） */
  occInNode?: number
  /** 该命中是否由草稿池实时文本计算得出 */
  fromDraft?: boolean
}

function renderSimTable(
  rows: string[][],
  cells: TableCellSpec[][] | undefined,
  colAligns: TableColAlign[] | undefined,
  borderless: boolean,
  keyPrefix: string,
  threeLine = false,
  tableStyle?: Record<string, string | number>,
  colWidthPcts?: string[],
  tblFormat?: DocFormatRecord['table'] | null,
  rowHeights?: Array<number | null>,
  findHl?: { query: string; caseSensitive: boolean; activeCellKey: string | null; activeOcc: number | null } | null,
  tableWidthPct?: number | null,
): unknown {
  const grid: TableCellSpec[][] = cells ?? rows.map((r) => r.map((text) => ({ text })))
  const rowSpanOf = (r: number, c: number): number => {
    if (grid[r]?.[c]?.vmerge !== 'restart') return 1
    let n = 1
    while (grid[r + n]?.[c]?.vmerge === 'continue') n += 1
    return n
  }
  const hasCols = colWidthPcts != null && colWidthPcts.length > 0
  const preset = borderless ? 'borderless' : (tblFormat?.style ?? (threeLine ? 'threeLine' : 'doubleOuter'))
  const borders = tableBorderStylesOf(preset)
  const fmtFont = tblFormat != null ? cssFontFamily(tblFormat.font, tblFormat.westFont) : undefined
  const fmtSize = tblFormat?.size != null ? String(tblFormat.size) + 'pt' : undefined
  const fmtLine = tblFormat?.lineSpacing != null ? String(tblFormat.lineSpacing) : undefined
  const headerBold = tblFormat?.headerBold !== false
  const headerAlign = (tblFormat?.headerAlign ?? 'center') as 'left' | 'center' | 'right'
  const bodyAlign = tblFormat?.align === 'both' ? 'justify' : (tblFormat?.align ?? 'left') as 'left' | 'center' | 'right' | 'justify'
  /** 表头底纹：格式显式给了就用；没给时外双内单/全网格按 Word 表样式默认浅灰，三线/无边框透明 */
  const headerBg = tblFormat == null
    ? undefined
    : (tblFormat.headerBg != null && tblFormat.headerBg.trim() !== ''
      ? tblFormat.headerBg
      : (preset === 'doubleOuter' || preset === 'grid' ? '#F2F2F2' : 'transparent'))
  const mergedStyle: Record<string, string | number> = {
    ...(hasCols ? { tableLayout: 'fixed' } : {}),
    ...(tableStyle ?? {}),
    ...(fmtFont != null ? { fontFamily: fmtFont } : {}),
    ...(fmtSize != null ? { fontSize: fmtSize } : {}),
    ...(fmtLine != null ? { lineHeight: fmtLine } : {}),
    ...borders.table,
    ...(tableWidthPct != null && tableWidthPct < 100
      ? { width: String(tableWidthPct) + '%', marginLeft: 'auto', marginRight: 'auto' }
      : {}),
  }
  const cls = 'sw-ap-tbl' + (borderless ? ' borderless' : (threeLine ? ' threeline' : ''))
  return h('table', { className: cls, style: mergedStyle },
    hasCols
      ? h('colgroup', null, colWidthPcts!.map((pct, ci) => h('col', {
        key: keyPrefix + '-col-' + String(ci),
        style: { width: pct },
      })))
      : null,
    h('tbody', null, grid.map((row, ri) => {
      const rh = rowHeights?.[ri]
      return h('tr', { key: keyPrefix + '-r' + String(ri), ...(rh != null && rh > 0 ? { style: { height: String(rh) + 'pt' } } : {}) },
      row.map((cell, ci) => {
        if (cell.merged === true || cell.vmerge === 'continue') return null
        const span = rowSpanOf(ri, ci)
        const colSpan = Math.max(1, Number(cell.colspan) || 1)
        const isHeader = ri === 0 && !borderless
        const tag = isHeader ? 'th' : 'td'
        const attrs: Record<string, unknown> = { key: keyPrefix + '-c' + String(ci) }
        if (span > 1) attrs.rowSpan = span
        if (colSpan > 1) attrs.colSpan = colSpan
        const colAlign = colAligns?.[ci]
        const align = cell.align ?? (isHeader ? headerAlign : (colAlign ?? bodyAlign))
        const cellBg = cell.shading === 'none'
          ? 'transparent'
          : (cell.shading != null && cell.shading !== ''
            ? (cell.shading.startsWith('#') ? cell.shading : '#' + cell.shading)
            : (isHeader ? headerBg : undefined))
        const vAlignCss = cell.vAlign === 'top' ? 'top' : cell.vAlign === 'bottom' ? 'bottom' : 'middle'
        const cellFontCss: Record<string, string> = {
          ...(cell.font != null && cell.font !== '' ? { fontFamily: cssFontFamily(cell.font, tblFormat?.westFont) } : {}),
          ...(cell.fontSize != null ? { fontSize: String(cell.fontSize) + 'pt' } : {}),
        }
        const cellStyle: Record<string, string | number> = isHeader
          ? {
            ...borders.th,
            ...cellBorderStylesOf(cell.borders),
            verticalAlign: vAlignCss,
            textAlign: align,
            ...cellFontCss,
            fontWeight: headerBold ? 700 : 400,
            ...(cellBg != null ? { background: cellBg } : {}),
          }
          : {
            ...borders.td,
            ...cellBorderStylesOf(cell.borders),
            verticalAlign: vAlignCss,
            textAlign: align,
            ...cellFontCss,
            ...(cellBg != null ? { background: cellBg } : {}),
          }
        attrs.style = cellStyle
        const cellKey = String(ri) + ':' + String(ci)
        const cellActiveOcc = findHl != null && findHl.activeCellKey === cellKey ? findHl.activeOcc : null
        return h(
          tag,
          attrs,
          cell.text.trim() === ''
            ? '\u00a0'
            : (findHl != null && findHl.query !== ''
              ? renderRichWithFindMarks(cell.text, findHl.query, findHl.caseSensitive, cellActiveOcc, keyPrefix + '-c' + cellKey)
              : renderInlineRich(cell.text)),
        )
      }),
    )
    })),
  )
}

interface TocTreeMeta {
  parentById: Map<string, string | null>
  hasChildrenSet: Set<string>
}

/** 按顺序与 level 推导目录项的直接父级与是否有子级 */
function buildTocTreeMeta(items: DocPreviewTocItem[]): TocTreeMeta {
  const parentById = new Map<string, string | null>()
  const hasChildrenSet = new Set<string>()
  const stack: Array<{ id: string; level: number }> = []
  for (const it of items) {
    while (stack.length > 0 && stack[stack.length - 1].level >= it.level) {
      stack.pop()
    }
    const parentId = stack.length > 0 ? stack[stack.length - 1].id : null
    parentById.set(it.id, parentId)
    if (parentId != null) hasChildrenSet.add(parentId)
    stack.push({ id: it.id, level: it.level })
  }
  return { parentById, hasChildrenSet }
}

/** 渲染封面表格（直接复用 cover-render.ts 的 renderCoverTable） */
const renderCoverSimTable = renderCoverTable

/** 预览上层就地编辑节点内容弹窗（支持渲染编辑 / 分栏预览 / 仅源码 / 仅预览 + 可视化表格 + 插图 + 选区定位） */
export function AssemblePreviewModal(props: AssemblePreviewModalProps): unknown {
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [data, setData] = useState<(DocPreviewResult & { coverPreviewLines: CoverPreviewLineLite[] }) | null>(null)
  const initViewportW = typeof window !== 'undefined' ? window.innerWidth : 1280
  const calcMobileFitZoom = (viewportW: number): number =>
    Math.max(45, Math.min(90, Math.floor(((viewportW - 32) / 810) * 100))) / 100
  const [tocDrawerMode, setTocDrawerMode] = useState<boolean>(() => initViewportW > 0 && initViewportW < 900)
  const tocDrawerPrevRef = useRef(initViewportW > 0 && initViewportW < 900)
  const [tocOpen, setTocOpen] = useState<boolean>(() => !(initViewportW > 0 && initViewportW < 900))
  const [collapsedToc, setCollapsedToc] = useState<Set<string>>(() => new Set())
  const tocCollapseInitRef = useRef(false)
  const [warnOpen, setWarnOpen] = useState(false)
  const [warnPos, setWarnPos] = useState<{ top: number; left: number }>({ top: 96, left: 160 })
  const [layout, setLayout] = useState<PreviewLayoutMode>('single')
  const [zoom, setZoom] = useState<number>(() => (initViewportW > 0 && initViewportW < 820 ? calcMobileFitZoom(initViewportW) : 1))
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const pendingPinchScrollRef = useRef<{ scrollLeft: number; scrollTop: number } | null>(null)
  const fitWidthModeRef = useRef(initViewportW > 0 && initViewportW < 820)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const isMobile = useMobileNarrow(768)
  const [fullscreen, setFullscreen] = useState(false)
  const isFullscreen = isMobile || fullscreen
  // 手机竖屏（<=768px）隐藏「多页」并排切换并自动锁定单页模式
  useEffect(() => {
    if (isMobile && layout !== 'single') setLayout('single')
  }, [isMobile, layout])
  const effectiveLayout: PreviewLayoutMode = isMobile ? 'single' : layout
  const [editorDeactivateSeq, setEditorDeactivateSeq] = useState(0)
  const [curPage, setCurPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [hlNodeId, setHlNodeId] = useState('')
  const [visRange, setVisRange] = useState<{ start: number; end: number }>({ start: 0, end: 8 })
  const [ctxMenu, setCtxMenu] = useState<{
    x: number
    y: number
    nodeId: string
    selectedText: string
    blockText: string
    pageOrientation?: 'portrait' | 'landscape'
    fromToolbarMore?: boolean
  } | null>(null)
  const [touchedGapPage, setTouchedGapPage] = useState<number | null>(null)
  const ctxMenuRef = useRef<HTMLDivElement | null>(null)
  const [activeStaticNodeId, setActiveStaticNodeId] = useState('')
  const [polishPanel, setPolishPanel] = useState<{
    x: number
    y: number
    nodeId: string
    selectedText: string
    isPartial?: boolean
  } | null>(null)
  const polishPanelRef = useRef(polishPanel)
  polishPanelRef.current = polishPanel
  const dataRef = useRef(data)
  dataRef.current = data
  const lastSelectionRef = useRef<CachedTextSelection | null>(null)
  const selHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [selBar, setSelBar] = useState<{ nodeId: string; text: string } | null>(null)
  const [kbBottomOffset, setKbBottomOffset] = useState(0)
  const [polishBusy, setPolishBusy] = useState(false)
  const [editNode, setEditNode] = useState<{ nodeId: string; title: string; headingNum: string; query: string; hasOutput?: boolean } | null>(null)
  const [editCoverOpen, setEditCoverOpen] = useState(false)
  const [signingId, setSigningId] = useState('')
  /** 当前生效格式：表格边框/表头底纹/标题编号都按它渲染；取不到时回落原有样式（老服务端兼容） */
  const [docFormat, setDocFormat] = useState<DocFormatRecord | null>(null)
  const [formatList, setFormatList] = useState<Array<{ id: string; name: string }>>([])
  const [formatBusy, setFormatBusy] = useState(false)
  /** 顶栏「浏览 / 直接编辑」模式 + 多节点草稿池与全局撤销/重做栈（复用 blockeditor.ts / coverblock.ts / svg-editor.ts） */
  type NodeDraft = {
    kind: 'node'
    key: string
    nodeId: string
    title: string
    headingNum: string
    md: string
    origMd: string
    note: string
    focusQuery: string
    focusTableHint?: FocusTableHint | null
    focusSeq: number
    loading: boolean
    err: string
    imgBusy: boolean
    tblEdit: { table: MdTable; range: { start: number; end: number } } | null
    insertTableTarget: { block: EditableBlock | null } | null
  }
  type CoverDraft = {
    kind: 'cover'
    key: '__cover__'
    md: string
    origMd: string
    coverType: string
    lines: CoverPreviewLineLite[]
    renderMode: 'values' | 'placeholder'
    formCatalog: ProjectFormCatalogLite | null
    loading: boolean
    err: string
    tblEdit: { block: CoverTableBlock; borderless: boolean; tableStyle?: CoverTableStyle } | null
  }
  type InlineDraft = NodeDraft | CoverDraft
  type ActiveEditBlockState = {
    nodeId: string
    blockIdx: number
    caretOffset: number | null
    tableCell: { r: number; c: number } | null
    seq: number
  }

  const [viewMode, setViewMode] = useState<'browse' | 'edit'>('browse')
  const [ribbonSlotEl, setRibbonSlotEl] = useState<HTMLDivElement | null>(null)
  const editingInnerElsRef = useRef<Map<number, HTMLDivElement>>(new Map())
  const editingRoRef = useRef<ResizeObserver | null>(null)
  const [editingInnerHeights, setEditingInnerHeights] = useState<Record<number, number>>({})
  const [drafts, setDrafts] = useState<Record<string, InlineDraft>>({})
  const [activeDraftKey, setActiveDraftKey] = useState<string>('')
  const [activeEditBlock, setActiveEditBlock] = useState<ActiveEditBlockState | null>(null)
  const activeEditBlockRef = useRef<ActiveEditBlockState | null>(null)
  activeEditBlockRef.current = activeEditBlock
  const frozenDraftRef = useRef<{ nodeId: string; blockIdx: number; md: string; blockCount: number } | null>(null)
  const projectionCacheRef = useRef<Map<string, { md: string; origFirst: DocPreviewBlock | undefined; blocks: DocPreviewBlock[] }>>(new Map())
  const lastEffectiveSpecRef = useRef<{
    baseSpec: DocPreviewSpec
    projectedRefs: DocPreviewBlock[][]
    blockCount: number
    spec: DocPreviewSpec
  } | null>(null)
  const [loadingInlineNodeId, setLoadingInlineNodeId] = useState<string>('')
  const [editingTitle, setEditingTitle] = useState<{
    nodeId: string
    origTitle: string
    draft: string
    saving: boolean
  } | null>(null)
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const titleCommitRef = useRef(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findReplaceOpen, setFindReplaceOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findReplaceText, setFindReplaceText] = useState('')
  const [findCase, setFindCase] = useState(false)
  const [findIdx, setFindIdx] = useState(0)
  const [findReplaceBusy, setFindReplaceBusy] = useState(false)
  const [findReplaceConfirm, setFindReplaceConfirm] = useState<{
    unitIds: string[]
    nodeCount: number
    query: string
    replacement: string
  } | null>(null)
  const findInRef = useRef<HTMLInputElement | null>(null)
  const replaceInRef = useRef<HTMLInputElement | null>(null)
  const findQueryRef = useRef('')
  findQueryRef.current = findQuery
  const [savingAll, setSavingAll] = useState(false)
  const [saveAllErr, setSaveAllErr] = useState('')
  const [histVer, setHistVer] = useState(0)
  const [svgEditTarget, setSvgEditTarget] = useState<{ rel: string; nodeId?: string } | null>(null)
  const [mediaRev, setMediaRev] = useState(0)
  const [closeGuardOpen, setCloseGuardOpen] = useState(false)
  const [saveNoteModal, setSaveNoteModal] = useState<{ sub: string; closeAfter: boolean } | null>(null)
  const [commentPanel, setCommentPanel] = useState<{ x: number; y: number; selectedText: string; nodeId?: string; sectionTitle?: string } | null>(null)
  const [reviewMode, setReviewMode] = useState(false)
  const [reviewDisplay, setReviewDisplay] = useState<'markup' | 'clean'>('markup')
  const [hfEdit, setHfEdit] = useState<
    | null
    | { kind: 'footer'; x: number; y: number; text: string; pageNumber: boolean; align: 'left' | 'center' | 'right' }
  >(null)
  const [inlineHeaderEdit, setInlineHeaderEdit] = useState<{ pageNum: number; text: string } | null>(null)
  const inlineHdrInputRef = useRef<HTMLInputElement | null>(null)
  const [hfSaving, setHfSaving] = useState(false)
  const [resolvedHeaderText, setResolvedHeaderText] = useState<string | null>(null)
  const [hasHeaderOverride, setHasHeaderOverride] = useState(false)
  const [headerFormFields, setHeaderFormFields] = useState<FormVarMenuField[]>([])
  const headerFormLoadedRef = useRef(false)

  // 全局批注侧栏状态与正文双向联动（全部 Hook 均置于顶层提前返回前）
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [commentsDrawerMode, setCommentsDrawerMode] = useState<boolean>(() => initViewportW > 0 && initViewportW < 1080)
  const [projectComments, setProjectComments] = useState<ProjectCommentView[]>([])
  const [commentsLoading, setCommentsLoading] = useState(false)
  const [cmtStatusFilter, setCmtStatusFilter] = useState<'open' | 'closed' | 'all'>('open')
  const cmtFilterInitRef = useRef(false)
  const [cmtSourceFilter, setCmtSourceFilter] = useState<CommentSourceFilter>('all')
  const [cmtQuery, setCmtQuery] = useState('')
  const [focusedCommentKey, setFocusedCommentKey] = useState('')
  const [pulseCommentKey, setPulseCommentKey] = useState('')
  const [cmtBusyKey, setCmtBusyKey] = useState('')
  const [cmtDelConfirmKey, setCmtDelConfirmKey] = useState('')
  const cmtPulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cmtCardRefs = useRef<Map<string, HTMLElement>>(new Map())

  const loadProjectComments = async (silent = false): Promise<void> => {
    if (props.dir === '') return
    if (!silent) setCommentsLoading(true)
    try {
      const res = await fetchProjectComments(props.dir)
      setProjectComments(res.comments)
      if (!cmtFilterInitRef.current) {
        cmtFilterInitRef.current = true
        if (res.openCount === 0 && res.total > 0) setCmtStatusFilter('all')
      }
    } catch {
      // 批注加载失败不阻断合稿预览
    } finally {
      if (!silent) setCommentsLoading(false)
    }
  }

  useEffect(() => {
    cmtFilterInitRef.current = false
    void loadProjectComments(false)
    return () => {
      if (cmtPulseTimerRef.current != null) clearTimeout(cmtPulseTimerRef.current)
    }
  }, [props.dir])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const syncDrawer = (): void => {
      setCommentsDrawerMode(window.innerWidth > 0 && window.innerWidth < 1080)
    }
    syncDrawer()
    window.addEventListener('resize', syncDrawer)
    return () => window.removeEventListener('resize', syncDrawer)
  }, [])

  const openCommentCount = useMemo(
    () => projectComments.filter((c) => c.status !== 'closed').length,
    [projectComments],
  )
  const openCommentsByNode = useMemo(() => {
    const map = new Map<string, ProjectCommentView[]>()
    for (const c of projectComments) {
      if (c.status === 'closed') continue
      for (const uid of c.unitIds) {
        const list = map.get(uid)
        if (list != null) list.push(c)
        else map.set(uid, [c])
      }
    }
    return map
  }, [projectComments])

  const commentChapterLabel = (c: ProjectCommentView): string => {
    for (const uid of c.unitIds) {
      const st = data?.nodeStates[uid]
      if (st != null) {
        const p = headingPrefixFor(docFormat, 2, st.headingNum)
        return p !== '' ? p + stripLeadingHeadingNumber(st.title) : st.title
      }
    }
    return c.chapterRefs[0] ?? '未关联章节'
  }

  const filteredProjectComments = useMemo(() => {
    const q = cmtQuery.trim().toLowerCase()
    return projectComments.filter((c) => {
      if (cmtStatusFilter === 'open' && c.status === 'closed') return false
      if (cmtStatusFilter === 'closed' && c.status !== 'closed') return false
      if (cmtSourceFilter !== 'all' && commentSourceKey(c) !== cmtSourceFilter) return false
      if (q !== '') {
        const chap = commentChapterLabel(c).toLowerCase()
        const hay = (c.text + ' ' + c.anchorQuote + ' ' + c.author + ' ' + c.code + ' ' + chap).toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [projectComments, cmtStatusFilter, cmtSourceFilter, cmtQuery, data, docFormat])

  const ensureHeaderFormFields = (): void => {
    if (headerFormLoadedRef.current) return
    headerFormLoadedRef.current = true
    void apiGet<{ ok?: boolean; fields?: FormVarMenuField[] }>(
      API + '/cover/form-catalog?dialog=' + encodeURIComponent(props.dir),
    )
      .then((res) => {
        if (res.ok === true && Array.isArray(res.fields)) setHeaderFormFields(res.fields)
      })
      .catch(() => {})
  }

  const saveInlineHeaderText = (nextText: string): void => {
    if (hfSaving) return
    setHfSaving(true)
    void apiPost<{
      ok?: boolean
      effectiveFormat?: DocFormatRecord
      resolvedHeaderText?: string
      hasHeaderOverride?: boolean
      error?: string
    }>(API + '/assemble/format', {
      dialog: props.dir,
      header: { text: nextText },
    })
      .then((j) => {
        if (j.ok === true && j.effectiveFormat != null) {
          setDocFormat(j.effectiveFormat)
          if (typeof j.resolvedHeaderText === 'string') setResolvedHeaderText(j.resolvedHeaderText)
          if (typeof j.hasHeaderOverride === 'boolean') setHasHeaderOverride(j.hasHeaderOverride)
          notifyFormatChanged(props.dir)
          setInlineHeaderEdit(null)
          props.toast(nextText.trim() === '' ? '已清除空页眉覆写并恢复跟随当前格式页眉' : '已更新本项目页眉文字并同步所有纸页')
        } else {
          props.toast('保存失败：' + String(j.error ?? '未知错误'))
        }
      })
      .catch((e: unknown) => props.toast('保存失败：' + (e instanceof Error ? e.message : String(e))))
      .finally(() => setHfSaving(false))
  }

  const resetInlineHeaderToFormat = (): void => {
    if (hfSaving) return
    setHfSaving(true)
    void apiPost<{
      ok?: boolean
      effectiveFormat?: DocFormatRecord
      resolvedHeaderText?: string
      hasHeaderOverride?: boolean
      error?: string
    }>(API + '/assemble/format', {
      dialog: props.dir,
      header: null,
    })
      .then((j) => {
        if (j.ok === true && j.effectiveFormat != null) {
          setDocFormat(j.effectiveFormat)
          if (typeof j.resolvedHeaderText === 'string') setResolvedHeaderText(j.resolvedHeaderText)
          setHasHeaderOverride(j.hasHeaderOverride === true)
          notifyFormatChanged(props.dir)
          setInlineHeaderEdit(null)
          props.toast('已恢复跟随当前格式页眉')
        } else {
          props.toast('恢复失败：' + String(j.error ?? '未知错误'))
        }
      })
      .catch((e: unknown) => props.toast('恢复失败：' + (e instanceof Error ? e.message : String(e))))
      .finally(() => setHfSaving(false))
  }

  const draftsRef = useRef<Record<string, InlineDraft>>({})
  draftsRef.current = drafts
  const pendingDraftSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingDraftSyncKeysRef = useRef<Set<string>>(new Set())
  const activeEditorFlushRef = useRef<(() => void) | null>(null)
  const undoStackRef = useRef<HistoryEntry[]>([])
  const redoStackRef = useRef<HistoryEntry[]>([])

  const flushPendingDraftSync = (): void => {
    if (pendingDraftSyncTimerRef.current != null) {
      clearTimeout(pendingDraftSyncTimerRef.current)
      pendingDraftSyncTimerRef.current = null
    }
    if (pendingDraftSyncKeysRef.current.size === 0) return
    const keys = Array.from(pendingDraftSyncKeysRef.current)
    pendingDraftSyncKeysRef.current.clear()
    setDrafts((prev) => {
      let changed = false
      let next = prev
      for (const k of keys) {
        const latest = draftsRef.current[k]
        if (latest != null && prev[k] !== latest) {
          if (!changed) {
            next = { ...prev }
            changed = true
          }
          next[k] = latest
        }
      }
      return changed ? next : prev
    })
    setHistVer((v) => v + 1)
  }

  useEffect(() => () => {
    if (pendingDraftSyncTimerRef.current != null) {
      clearTimeout(pendingDraftSyncTimerRef.current)
      pendingDraftSyncTimerRef.current = null
    }
  }, [])

  const activeDraft: InlineDraft | null = activeDraftKey !== '' ? (drafts[activeDraftKey] ?? null) : null
  const dirtyDrafts = Object.values(drafts).filter((d) => !d.loading && d.md !== d.origMd)
  const dirtyCount = dirtyDrafts.length
  const canUndo = undoStackRef.current.length > 0 && histVer >= 0
  const canRedo = redoStackRef.current.length > 0 && histVer >= 0

  const canvasRef = useRef<HTMLDivElement | null>(null)
  const warnBtnRef = useRef<HTMLButtonElement | null>(null)
  const pageRefs = useRef<Map<number, HTMLElement>>(new Map())
  const hlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const maskDownRef = useRef(false)

  const loadPreview = async (preserveScroll = false): Promise<void> => {
    const savedScroll = preserveScroll ? (canvasRef.current?.scrollTop ?? 0) : 0
    if (!preserveScroll) setLoading(true)
    setErr('')
    try {
      const j = await apiGet<DocPreviewResult & { ok?: boolean; error?: string; coverPreviewLines?: CoverPreviewLineLite[] }>(
        API + '/assemble/preview?dialog=' + encodeURIComponent(props.dir),
      )
      if (j.ok !== true || j.spec == null) {
        setErr(String(j.error ?? '无法加载合稿全文预览'))
        return
      }
      projectionCacheRef.current.clear()
      lastEffectiveSpecRef.current = null
      frozenDraftRef.current = null
      setData({
        spec: j.spec,
        coverPreviewLines: Array.isArray(j.coverPreviewLines) ? j.coverPreviewLines : [],
        tocItems: j.tocItems ?? [],
        nodeStates: j.nodeStates ?? {},
        nodeSources: j.nodeSources ?? {},
        unconfirmedCount: j.unconfirmedCount ?? 0,
        warnings: j.warnings ?? [],
      })
      if (preserveScroll && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (canvasRef.current != null) canvasRef.current.scrollTop = savedScroll
        })
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadPreview(false)
  }, [props.dir])

  // 生效格式与格式列表随项目和格式变更广播即时刷新
  useEffect(() => {
    let alive = true
    headerFormLoadedRef.current = false
    setHeaderFormFields([])
    const loadFormats = (): void => {
      void apiGet<{ ok?: boolean; items?: Array<{ id: string; name: string }> }>(API + '/formats')
        .then((r) => { if (alive && Array.isArray(r.items)) setFormatList(r.items) })
        .catch(() => {})
    }
    const loadFormatMeta = (force = false): void => {
      void apiGet<{
        ok?: boolean
        effectiveFormat?: DocFormatRecord
        resolvedHeaderText?: string
        hasHeaderOverride?: boolean
      }>(API + '/assemble/format?dialog=' + encodeURIComponent(props.dir))
        .then((r) => {
          if (!alive) return
          if (force) {
            projectionCacheRef.current.clear()
            lastEffectiveSpecRef.current = null
          }
          if (r.effectiveFormat != null) setDocFormat(r.effectiveFormat)
          if (typeof r.resolvedHeaderText === 'string') setResolvedHeaderText(r.resolvedHeaderText)
          setHasHeaderOverride(r.hasHeaderOverride === true)
          if (r.effectiveFormat == null) {
            void (force ? loadEffectiveFormat(props.dir, true) : loadEffectiveFormat(props.dir)).then((f) => { if (alive) setDocFormat(f) })
          }
        })
        .catch(() => {
          void (force ? loadEffectiveFormat(props.dir, true) : loadEffectiveFormat(props.dir)).then((f) => { if (alive) setDocFormat(f) })
        })
    }
    loadFormats()
    loadFormatMeta(false)
    const onChanged = (): void => {
      loadFormats()
      loadFormatMeta(true)
      void loadPreview(true)
    }
    if (typeof window !== 'undefined') window.addEventListener(FORMAT_CHANGED_EVENT, onChanged)
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(FORMAT_CHANGED_EVENT, onChanged)
    }
  }, [props.dir])

  const switchProjectFormat = async (nextFormatId: string): Promise<void> => {
    if (formatBusy || nextFormatId === '' || nextFormatId === (docFormat?.id ?? '')) return
    setFormatBusy(true)
    try {
      const j = await apiPost<{
        ok?: boolean
        effectiveFormat?: DocFormatRecord
        effectiveFormatName?: string
        resolvedHeaderText?: string
        hasHeaderOverride?: boolean
        error?: string
      }>(
        API + '/assemble/format',
        { dialog: props.dir, formatId: nextFormatId },
      )
      if (j.ok !== true) {
        props.toast('切换格式失败：' + String(j.error ?? '未知错误'))
        return
      }
      if (j.effectiveFormat != null) setDocFormat(j.effectiveFormat)
      if (typeof j.resolvedHeaderText === 'string') setResolvedHeaderText(j.resolvedHeaderText)
      setHasHeaderOverride(j.hasHeaderOverride === true)
      notifyFormatChanged(props.dir)
      props.toast('已切换项目合稿格式：' + String(j.effectiveFormatName ?? nextFormatId))
    } catch (e) {
      props.toast('切换格式失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setFormatBusy(false)
    }
  }

  const requestClosePreview = (): void => {
    if (savingAll) return
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    const hasDirty = Object.values(draftsRef.current).some((d) => !d.loading && d.md !== d.origMd)
    if (hasDirty || dirtyCount > 0) {
      setCloseGuardOpen(true)
      return
    }
    props.onClose()
  }

  const refreshInlineCoverPreview = async (md: string, renderMode: 'values' | 'placeholder'): Promise<void> => {
    try {
      const j = await apiPost<{ ok?: boolean; lines?: CoverPreviewLineLite[] }>(API + '/cover/preview', {
        dialog: props.dir,
        source: 'project',
        md,
        renderMode,
      })
      if (j.ok === true && Array.isArray(j.lines)) {
        setDrafts((prev) => {
          const cur = prev.__cover__
          if (cur == null || cur.kind !== 'cover') return prev
          return { ...prev, __cover__: { ...cur, lines: j.lines! } }
        })
      }
    } catch { /* ignore */ }
  }

  const updateDraftMd = (key: string, nextMd: string, recordHistory = true, deferCommit = false): void => {
    const cur = draftsRef.current[key]
    if (cur == null || cur.md === nextMd) return
    let histPushed = false
    if (recordHistory) {
      if (pushSingleHistory(undoStackRef.current, key, cur.md, nextMd)) {
        redoStackRef.current = []
        histPushed = true
      }
    }
    const nextDraftItem: InlineDraft = { ...cur, md: nextMd, err: '' }
    draftsRef.current = { ...draftsRef.current, [key]: nextDraftItem }
    if (
      deferCommit
      && cur.kind === 'node'
      && activeEditBlockRef.current != null
      && activeEditBlockRef.current.nodeId === key
    ) {
      const frozen = frozenDraftRef.current
      const prevCount = frozen != null && frozen.nodeId === key
        ? frozen.blockCount
        : parseEditableBlocks(cur.md).length
      const nextCount = parseEditableBlocks(nextMd).length
      if (nextCount === prevCount) {
        pendingDraftSyncKeysRef.current.add(key)
        if (pendingDraftSyncTimerRef.current != null) clearTimeout(pendingDraftSyncTimerRef.current)
        pendingDraftSyncTimerRef.current = setTimeout(() => {
          pendingDraftSyncTimerRef.current = null
          flushPendingDraftSync()
        }, 120)
        return
      }
    }
    pendingDraftSyncKeysRef.current.delete(key)
    if (pendingDraftSyncKeysRef.current.size === 0 && pendingDraftSyncTimerRef.current != null) {
      clearTimeout(pendingDraftSyncTimerRef.current)
      pendingDraftSyncTimerRef.current = null
    }
    if (histPushed) setHistVer((v) => v + 1)
    setDrafts((prev) => {
      const item = prev[key]
      if (item == null) return prev
      return { ...prev, [key]: { ...item, md: nextMd, err: '' } }
    })
    if (cur.kind === 'cover') {
      void refreshInlineCoverPreview(nextMd, cur.renderMode)
    }
  }

  const performUndo = (): void => {
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    const res = applyHistoryUndo(undoStackRef.current, redoStackRef.current, draftsRef.current)
    if (res == null) return
    if (res.appliedKeys.length === 0) {
      setHistVer((v) => v + 1)
      return
    }
    const appliedSet = new Set(res.appliedKeys)
    const nextDrafts: Record<string, InlineDraft> = { ...res.nextDrafts }
    for (const k of res.appliedKeys) {
      const item = nextDrafts[k]
      if (item != null) nextDrafts[k] = { ...item, err: '' }
    }
    draftsRef.current = nextDrafts
    setDrafts((prev) => {
      const out = { ...prev }
      for (const k of appliedSet) {
        const item = nextDrafts[k]
        if (item != null && out[k] != null) out[k] = item
      }
      return out
    })
    if (res.focusKey !== '') setActiveDraftKey(res.focusKey)
    frozenDraftRef.current = null
    if (activeEditBlockRef.current != null && appliedSet.has(activeEditBlockRef.current.nodeId)) {
      const nd = nextDrafts[activeEditBlockRef.current.nodeId]
      const cnt = nd?.kind === 'node' ? parseEditableBlocks(nd.md).length : 0
      if (activeEditBlockRef.current.blockIdx >= cnt) setActiveEditBlock(null)
    }
    for (const ch of res.entry.changes) {
      const item = nextDrafts[ch.key]
      if (item?.kind === 'cover') void refreshInlineCoverPreview(ch.beforeMd, item.renderMode)
    }
    setHistVer((v) => v + 1)
  }

  const performRedo = (): void => {
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    const res = applyHistoryRedo(undoStackRef.current, redoStackRef.current, draftsRef.current)
    if (res == null) return
    if (res.appliedKeys.length === 0) {
      setHistVer((v) => v + 1)
      return
    }
    const appliedSet = new Set(res.appliedKeys)
    const nextDrafts: Record<string, InlineDraft> = { ...res.nextDrafts }
    for (const k of res.appliedKeys) {
      const item = nextDrafts[k]
      if (item != null) nextDrafts[k] = { ...item, err: '' }
    }
    draftsRef.current = nextDrafts
    setDrafts((prev) => {
      const out = { ...prev }
      for (const k of appliedSet) {
        const item = nextDrafts[k]
        if (item != null && out[k] != null) out[k] = item
      }
      return out
    })
    if (res.focusKey !== '') setActiveDraftKey(res.focusKey)
    frozenDraftRef.current = null
    if (activeEditBlockRef.current != null && appliedSet.has(activeEditBlockRef.current.nodeId)) {
      const nd = nextDrafts[activeEditBlockRef.current.nodeId]
      const cnt = nd?.kind === 'node' ? parseEditableBlocks(nd.md).length : 0
      if (activeEditBlockRef.current.blockIdx >= cnt) setActiveEditBlock(null)
    }
    for (const ch of res.entry.changes) {
      const item = nextDrafts[ch.key]
      if (item?.kind === 'cover') void refreshInlineCoverPreview(ch.afterMd, item.renderMode)
    }
    setHistVer((v) => v + 1)
  }

  const openReqSeqRef = useRef(0)
  const pendingInlineScrollRef = useRef<{
    nodeId: string
    scrollTop: number
    origClientY: number
    query: string
    tableHint?: FocusTableHint | null
  } | null>(null)
  const pendingExitScrollRef = useRef<{
    nodeId: string
    origClientY: number
    scrollTop: number
  } | null>(null)

  const captureExitAnchor = (preferredNodeId?: string): void => {
    const canvas = canvasRef.current
    if (canvas == null) return
    const cRect = canvas.getBoundingClientRect()
    const preferId = (preferredNodeId ?? activeDraftKey).trim()
    if (preferId !== '' && preferId !== '__cover__') {
      const host = canvas.querySelector<HTMLElement>('[data-inline-node-id="' + preferId + '"]')
      if (host != null) {
        const r = host.getBoundingClientRect()
        if (r.bottom > cRect.top && r.top < cRect.bottom) {
          pendingExitScrollRef.current = { nodeId: preferId, origClientY: r.top, scrollTop: canvas.scrollTop }
          return
        }
      }
    }
    const nodes = canvas.querySelectorAll<HTMLElement>('[data-inline-node-id], [data-node-id]')
    let best: { nodeId: string; top: number; dist: number } | null = null
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i]
      const nid = el.getAttribute('data-inline-node-id') || el.getAttribute('data-node-id') || ''
      if (nid === '' || nid === '__cover__') continue
      const r = el.getBoundingClientRect()
      if (r.bottom < cRect.top) continue
      const dist = Math.abs(r.top - cRect.top)
      if (best == null || dist < best.dist) best = { nodeId: nid, top: r.top, dist }
    }
    if (best != null) {
      pendingExitScrollRef.current = { nodeId: best.nodeId, origClientY: best.top, scrollTop: canvas.scrollTop }
    } else {
      pendingExitScrollRef.current = { nodeId: '', origClientY: cRect.top, scrollTop: canvas.scrollTop }
    }
  }

  const pickInlineAnchorEl = (host: HTMLElement, qNorm: string): HTMLElement => {
    const activeTbl = host.querySelector<HTMLElement>('[data-tbl-active="1"]')
    if (activeTbl != null) return activeTbl
    const activeItem = host.querySelector<HTMLElement>('.sw-be-item.active, .sw-be-item.hl-hit')
    if (activeItem != null) return activeItem
    if (qNorm !== '') {
      const items = host.querySelectorAll<HTMLElement>('.sw-be-item')
      for (let i = 0; i < items.length; i += 1) {
        const t = (items[i].textContent ?? '').replace(/\s+/g, '')
        if (t.includes(qNorm)) return items[i]
      }
    }
    return host
  }

  // 进入/退出原地直编均在浏览器首帧 paint 之前通过 useLayoutEffect 同步锁稳 scrollTop，消灭闪跳
  useLayoutEffect(() => {
    const saved = pendingInlineScrollRef.current
    if (saved != null) {
      const canvas = canvasRef.current
      const host = canvas?.querySelector<HTMLElement>('[data-inline-node-id="' + saved.nodeId + '"]') ?? null
      if (canvas != null && host != null) {
        pendingInlineScrollRef.current = null
        const qNorm = saved.query.replace(/\s+/g, '')
        const hasTableHint = saved.tableHint != null
        const syncAnchor = pickInlineAnchorEl(host, qNorm)
        const syncDelta = syncAnchor.getBoundingClientRect().top - saved.origClientY
        if (Math.abs(syncDelta) > 1) {
          canvas.scrollTop = Math.max(0, canvas.scrollTop + syncDelta)
        }
        // 挂 1 帧 rAF（表格焦点由子组件 useEffect 定高时最多等 16 帧）做最终像素微调校验
        if (typeof requestAnimationFrame === 'function') {
          const maxTries = 16
          let tries = 0
          const fineTune = (): void => {
            tries += 1
            const curCanvas = canvasRef.current
            if (curCanvas == null) return
            const curHost = curCanvas.querySelector<HTMLElement>('[data-inline-node-id="' + saved.nodeId + '"]')
            if (curHost == null) return
            const tblActive = hasTableHint ? curHost.querySelector<HTMLElement>('[data-tbl-active="1"]') : null
            if (hasTableHint && tblActive == null && tries < maxTries) {
              requestAnimationFrame(fineTune)
              return
            }
            const curAnchor = tblActive ?? pickInlineAnchorEl(curHost, qNorm)
            if (curAnchor.isConnected) {
              const d2 = curAnchor.getBoundingClientRect().top - saved.origClientY
              if (Math.abs(d2) > 1) {
                curCanvas.scrollTop = Math.max(0, curCanvas.scrollTop + d2)
              }
            }
          }
          requestAnimationFrame(fineTune)
        }
      }
      return
    }
    const exitSaved = pendingExitScrollRef.current
    if (exitSaved != null && activeDraftKey === '') {
      const canvas = canvasRef.current
      if (canvas == null) return
      pendingExitScrollRef.current = null
      if (exitSaved.nodeId !== '') {
        const target = canvas.querySelector<HTMLElement>('[data-node-id="' + exitSaved.nodeId + '"]')
        if (target != null) {
          const delta = target.getBoundingClientRect().top - exitSaved.origClientY
          if (Math.abs(delta) > 1) {
            canvas.scrollTop = Math.max(0, canvas.scrollTop + delta)
          }
          return
        }
      }
      canvas.scrollTop = exitSaved.scrollTop
    }
  }, [drafts, activeDraftKey, viewMode, data, docFormat])

  const exitActiveBlockEdit = (): void => {
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    frozenDraftRef.current = null
    setActiveEditBlock(null)
    setActiveDraftKey('')
  }

  // 切入审阅修订留痕模式时，自动退出单块聚焦并解冻分页，确保留痕差异即时渲染
  useEffect(() => {
    if (reviewMode && reviewDisplay === 'markup' && activeEditBlockRef.current != null) {
      exitActiveBlockEdit()
    }
  }, [reviewMode, reviewDisplay])

  /** 0ms 同步初始化节点草稿（直接复用预览接口预载的 data.nodeSources，无网络等待与塌缩闪动） */
  const ensureNodeDraftSync = (nodeId: string): NodeDraft | null => {
    const existing = draftsRef.current[nodeId]
    if (existing != null && existing.kind === 'node' && !existing.loading) return existing
    const st = dataRef.current?.nodeStates[nodeId]
    if (st == null || !st.isText) return null
    const preloaded = dataRef.current?.nodeSources?.[nodeId]
    const rawMd = typeof preloaded === 'string'
      ? preloaded
      : (!st.hasOutput ? '' : null)
    if (rawMd == null) return null
    const ready: NodeDraft = {
      kind: 'node',
      key: nodeId,
      nodeId,
      title: st.title,
      headingNum: st.headingNum,
      md: rawMd,
      origMd: rawMd,
      note: '',
      focusQuery: '',
      focusTableHint: null,
      focusSeq: 0,
      loading: false,
      err: '',
      imgBusy: false,
      tblEdit: null,
      insertTableTarget: null,
    }
    draftsRef.current = { ...draftsRef.current, [nodeId]: ready }
    setDrafts((prev) => (prev[nodeId] != null ? prev : { ...prev, [nodeId]: ready }))
    return ready
  }

  /** 真 Word 单块原地激活：0ms 就地激活目标块并落精确光标/单元格，整节其余块与后续页保持静态纸面 */
  const activateSingleBlock = (
    nodeId: string,
    blockIdx: number,
    caretOffset: number | null,
    tableCell: { r: number; c: number } | null,
    anchorEl?: HTMLElement | null,
    clientY?: number,
  ): boolean => {
    const d = ensureNodeDraftSync(nodeId)
    if (d == null) return false
    const curActive = activeEditBlockRef.current
    if (curActive != null && (curActive.nodeId !== nodeId || curActive.blockIdx !== blockIdx)) {
      activeEditorFlushRef.current?.()
      flushPendingDraftSync()
    }
    const canvas = canvasRef.current
    if (canvas != null) {
      const origClientY = anchorEl != null && anchorEl.isConnected
        ? anchorEl.getBoundingClientRect().top
        : (clientY ?? (canvas.getBoundingClientRect().top + 120))
      pendingInlineScrollRef.current = {
        nodeId,
        scrollTop: canvas.scrollTop,
        origClientY,
        query: '',
        tableHint: tableCell != null ? { cellText: '', rowTexts: [], colIdx: tableCell.c, headerTexts: [] } : null,
      }
    }
    const latestDraft = draftsRef.current[nodeId]
    const latestMd = latestDraft?.kind === 'node' ? latestDraft.md : d.md
    frozenDraftRef.current = {
      nodeId,
      blockIdx,
      md: latestMd,
      blockCount: parseEditableBlocks(latestMd).length,
    }
    const nextSeq = (openReqSeqRef.current += 1)
    setLoadingInlineNodeId('')
    setViewMode('edit')
    setActiveDraftKey(nodeId)
    setActiveEditBlock({ nodeId, blockIdx, caretOffset, tableCell, seq: nextSeq })
    return true
  }

  const openInlineNode = async (
    nodeId: string,
    query = '',
    anchorEl?: HTMLElement | null,
    clientY?: number,
    tableHint: FocusTableHint | null = null,
  ): Promise<void> => {
    const st = data?.nodeStates[nodeId]
    if (st == null || !st.isText) return
    const reqSeq = (openReqSeqRef.current += 1)
    const captureAnchor = (): { scrollTop: number; origClientY: number } | null => {
      const canvas = canvasRef.current
      if (canvas == null) return null
      const origClientY = anchorEl != null && anchorEl.isConnected
        ? anchorEl.getBoundingClientRect().top
        : (clientY ?? (canvas.getBoundingClientRect().top + 120))
      return { scrollTop: canvas.scrollTop, origClientY }
    }
    const existing = draftsRef.current[nodeId]
    if (existing != null && existing.kind === 'node') {
      const snap = captureAnchor()
      if (snap != null) {
        pendingInlineScrollRef.current = { nodeId, scrollTop: snap.scrollTop, origClientY: snap.origClientY, query, tableHint }
      }
      setLoadingInlineNodeId('')
      setViewMode('edit')
      setActiveDraftKey(nodeId)
      if (query !== '' || tableHint != null) {
        setDrafts((prev) => {
          const cur = prev[nodeId]
          if (cur == null || cur.kind !== 'node') return prev
          return { ...prev, [nodeId]: { ...cur, focusQuery: query, focusTableHint: tableHint, focusSeq: cur.focusSeq + 1 } }
        })
      }
      return
    }
    // 空章节（无产物）直接以空串初始化，避免请求 /artifact 报「产物不存在」
    if (!st.hasOutput) {
      const snap = captureAnchor()
      if (snap != null) {
        pendingInlineScrollRef.current = { nodeId, scrollTop: snap.scrollTop, origClientY: snap.origClientY, query, tableHint }
      }
      const readyDraft: NodeDraft = {
        kind: 'node',
        key: nodeId,
        nodeId,
        title: st.title,
        headingNum: st.headingNum,
        md: '',
        origMd: '',
        note: '',
        focusQuery: query,
        focusTableHint: tableHint,
        focusSeq: query !== '' || tableHint != null ? 1 : 0,
        loading: false,
        err: '',
        imgBusy: false,
        tblEdit: null,
        insertTableTarget: null,
      }
      draftsRef.current = { ...draftsRef.current, [nodeId]: readyDraft }
      setLoadingInlineNodeId('')
      setViewMode('edit')
      setActiveDraftKey(nodeId)
      setDrafts((prev) => ({ ...prev, [nodeId]: readyDraft }))
      return
    }
    // 静默拉取 /artifact，绝不提前写入加载占位草稿，避免纸页先塌缩再拉长
    setLoadingInlineNodeId(nodeId)
    try {
      const j = await apiGet<{ ok?: boolean; text?: string; error?: string }>(
        API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(nodeId) + '&full=1',
      )
      if (openReqSeqRef.current !== reqSeq) return
      setLoadingInlineNodeId((cur) => (cur === nodeId ? '' : cur))
      if (j.ok !== true || typeof j.text !== 'string') {
        props.toast('读取节点内容失败：' + String(j.error ?? '未知错误'))
        return
      }
      const txt = j.text
      // 返回后再重采样一次原点击元素 clientY，抵消请求期间微滚偏差
      const snap = captureAnchor()
      if (snap != null) {
        pendingInlineScrollRef.current = { nodeId, scrollTop: snap.scrollTop, origClientY: snap.origClientY, query, tableHint }
      }
      const readyDraft: NodeDraft = {
        kind: 'node',
        key: nodeId,
        nodeId,
        title: st.title,
        headingNum: st.headingNum,
        md: txt,
        origMd: txt,
        note: '',
        focusQuery: query,
        focusTableHint: tableHint,
        focusSeq: query !== '' || tableHint != null ? 1 : 0,
        loading: false,
        err: '',
        imgBusy: false,
        tblEdit: null,
        insertTableTarget: null,
      }
      // 同一渲染批次原子切换 DOM，由 useLayoutEffect 同步对齐滚动位置
      setViewMode('edit')
      setActiveDraftKey(nodeId)
      setDrafts((prev) => ({ ...prev, [nodeId]: readyDraft }))
    } catch (e) {
      if (openReqSeqRef.current !== reqSeq) return
      setLoadingInlineNodeId((cur) => (cur === nodeId ? '' : cur))
      props.toast('读取节点内容失败：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const openInlineCover = async (): Promise<void> => {
    setViewMode('edit')
    setActiveDraftKey('__cover__')
    if (draftsRef.current.__cover__ != null) return
    const initCover: CoverDraft = {
      kind: 'cover',
      key: '__cover__',
      md: '',
      origMd: '',
      coverType: '',
      lines: [],
      renderMode: 'values',
      formCatalog: null,
      loading: true,
      err: '',
      tblEdit: null,
    }
    setDrafts((prev) => ({ ...prev, __cover__: initCover }))
    try {
      const [cj, catJ] = await Promise.all([
        apiGet<{ ok?: boolean; md?: string; type?: string; id?: string; lines?: CoverPreviewLineLite[]; error?: string }>(
          API + '/cover?dialog=' + encodeURIComponent(props.dir),
        ),
        apiGet<{ ok?: boolean; fields?: ProjectFormCatalogLite['fields']; tables?: ProjectFormCatalogLite['tables'] }>(
          API + '/cover/form-catalog?dialog=' + encodeURIComponent(props.dir),
        ).catch(() => ({ ok: false as const })),
      ])
      if (cj.ok !== true) {
        setDrafts((prev) => {
          const cur = prev.__cover__
          if (cur == null || cur.kind !== 'cover') return prev
          return { ...prev, __cover__: { ...cur, loading: false, err: String(cj.error ?? '读取封面失败') } }
        })
        return
      }
      const md = String(cj.md ?? '')
      const catalog: ProjectFormCatalogLite | null = catJ.ok === true
        ? {
            fields: Array.isArray((catJ as { fields?: ProjectFormCatalogLite['fields'] }).fields) ? (catJ as { fields: ProjectFormCatalogLite['fields'] }).fields : [],
            tables: Array.isArray((catJ as { tables?: ProjectFormCatalogLite['tables'] }).tables) ? (catJ as { tables: ProjectFormCatalogLite['tables'] }).tables : [],
          }
        : null
      if (catalog != null && catalog.fields.length > 0) {
        headerFormLoadedRef.current = true
        setHeaderFormFields(catalog.fields)
      }
      setDrafts((prev) => {
        const cur = prev.__cover__
        if (cur == null || cur.kind !== 'cover') return prev
        return {
          ...prev,
          __cover__: {
            ...cur,
            loading: false,
            md,
            origMd: md,
            coverType: String(cj.id ?? cj.type ?? ''),
            lines: Array.isArray(cj.lines) ? cj.lines : [],
            formCatalog: catalog,
          },
        }
      })
    } catch (e) {
      setDrafts((prev) => {
        const cur = prev.__cover__
        if (cur == null || cur.kind !== 'cover') return prev
        return { ...prev, __cover__: { ...cur, loading: false, err: e instanceof Error ? e.message : String(e) } }
      })
    }
  }

  const executeSaveAllDrafts = async (noteOverride = ''): Promise<boolean> => {
    if (savingAll) return false
    // 先把当前激活编辑块尚未失焦/尚未同步的 DOM 输入刷入 draftsRef.current，彻底消除竞态丢改动
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    const targets = Object.values(draftsRef.current).filter((d) => !d.loading && d.md !== d.origMd)
    if (targets.length === 0) {
      props.toast('暂无需要保存的改动')
      return true
    }
    setSavingAll(true)
    setSaveAllErr('')
    let savedCount = 0
    const failedKeys = new Set<string>()
    const errors: string[] = []
    const sharedNote = noteOverride.trim()
    for (const d of targets) {
      if (d.md.trim() === '') {
        failedKeys.add(d.key)
        errors.push((d.kind === 'cover' ? '封面' : d.title) + '：内容为空')
        continue
      }
      try {
        if (d.kind === 'cover') {
          const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/cover', {
            dialog: props.dir,
            type: d.coverType,
            md: d.md,
          })
          if (j.ok !== true) {
            failedKeys.add(d.key)
            errors.push('封面：' + String(j.error ?? '保存失败'))
            continue
          }
          savedCount += 1
        } else {
          const trimmedNote = sharedNote !== '' ? sharedNote : d.note.trim()
          const j = await apiPost<{ ok?: boolean; unchanged?: boolean; n?: number; error?: string }>(API + '/unit/artifact', {
            dialog: props.dir,
            id: d.nodeId,
            text: d.md,
            ...(trimmedNote !== '' ? { note: trimmedNote } : {}),
          })
          if (j.ok !== true) {
            failedKeys.add(d.key)
            errors.push(d.title + '：' + String(j.error ?? '保存失败'))
            continue
          }
          savedCount += 1
        }
      } catch (e) {
        failedKeys.add(d.key)
        errors.push((d.kind === 'cover' ? '封面' : d.title) + '：' + (e instanceof Error ? e.message : String(e)))
      }
    }
    if (failedKeys.size === 0) {
      captureExitAnchor(activeDraftKey)
      frozenDraftRef.current = null
      setActiveEditBlock(null)
      setDrafts({})
      setActiveDraftKey('')
      undoStackRef.current = []
      redoStackRef.current = []
      setHistVer((v) => v + 1)
      props.toast('已全部保存 ' + String(savedCount) + ' 处修改并刷新预览')
    } else {
      setDrafts((prev) => {
        const next: Record<string, InlineDraft> = {}
        for (const [k, v] of Object.entries(prev)) {
          if (failedKeys.has(k)) next[k] = v
        }
        return next
      })
      setSaveAllErr(errors.join('；'))
      if (savedCount > 0) props.toast('已保存 ' + String(savedCount) + ' 处，另有 ' + String(failedKeys.size) + ' 处保存失败')
    }
    setSavingAll(false)
    if (savedCount > 0) {
      await loadPreview(true)
      props.onRefresh()
    }
    return failedKeys.size === 0
  }

  /**
   * 统一保存入口（草稿条「保存修改」、Ctrl+S、关闭确认「保存并关闭」共用）：
   * - 先同步刷出当前激活块的未提交输入；
   * - 若包含正文节点改动，弹出全站统一的 VersionNoteModal 填写/确认版本备注后再保存；
   * - 若仅修改封面无正文节点变动，直接保存无需弹备注框。
   */
  const requestSaveAllDrafts = (opts?: { closeAfter?: boolean }): void => {
    if (savingAll) return
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    const targets = Object.values(draftsRef.current).filter((d) => !d.loading && d.md !== d.origMd)
    if (targets.length === 0) {
      if (opts?.closeAfter === true) {
        setCloseGuardOpen(false)
        props.onClose()
      } else {
        props.toast('暂无需要保存的改动')
      }
      return
    }
    const hasNodeChanges = targets.some((d) => d.kind === 'node')
    if (hasNodeChanges) {
      const sub = targets
        .map((d) => (d.kind === 'cover' ? '封面' : ((d.headingNum !== '' ? d.headingNum + ' ' : '') + d.title)))
        .join('、')
      setCloseGuardOpen(false)
      setSaveNoteModal({ sub, closeAfter: opts?.closeAfter === true })
      return
    }
    void executeSaveAllDrafts('').then((ok) => {
      if (ok && opts?.closeAfter === true) {
        setCloseGuardOpen(false)
        props.onClose()
      }
    })
  }

  const discardAllDrafts = (): void => {
    if (savingAll) return
    if (pendingDraftSyncTimerRef.current != null) {
      clearTimeout(pendingDraftSyncTimerRef.current)
      pendingDraftSyncTimerRef.current = null
    }
    pendingDraftSyncKeysRef.current.clear()
    captureExitAnchor(activeDraftKey)
    frozenDraftRef.current = null
    setActiveEditBlock(null)
    setDrafts({})
    setActiveDraftKey('')
    setSaveAllErr('')
    undoStackRef.current = []
    redoStackRef.current = []
    setHistVer((v) => v + 1)
  }

  const clearSelectionTracking = (): void => {
    if (selHideTimerRef.current != null) {
      clearTimeout(selHideTimerRef.current)
      selHideTimerRef.current = null
    }
    lastSelectionRef.current = null
    setSelBar(null)
  }

  const snapshotSelectionForNode = (nodeId: string): void => {
    if (typeof window === 'undefined' || nodeId === '') return
    const live = (window.getSelection?.()?.toString() ?? '').trim()
    if (live !== '') {
      lastSelectionRef.current = { text: live, scopeId: nodeId, at: Date.now() }
    }
  }

  // 监听预览画布内（非内嵌 RenderedBlockEditor）文本节点选区变化，驱动移动端底部选区胶囊与触控防丢选区
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onSelectionChange = (): void => {
      if (polishPanelRef.current != null) return
      const canvas = canvasRef.current
      if (canvas == null) return
      const sel = window.getSelection?.()
      const rawText = sel != null && !sel.isCollapsed ? sel.toString().trim() : ''
      if (rawText === '' || sel == null || sel.rangeCount === 0) {
        if (selHideTimerRef.current != null) clearTimeout(selHideTimerRef.current)
        selHideTimerRef.current = setTimeout(() => {
          selHideTimerRef.current = null
          const curSel = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
          if (curSel === '') setSelBar(null)
        }, 260)
        return
      }
      const anchorNode = sel.anchorNode
      const focusNode = sel.focusNode
      const anchorEl = anchorNode != null
        ? (anchorNode.nodeType === 1 ? (anchorNode as HTMLElement) : anchorNode.parentElement)
        : null
      const focusEl = focusNode != null
        ? (focusNode.nodeType === 1 ? (focusNode as HTMLElement) : focusNode.parentElement)
        : null
      if (anchorEl == null || !canvas.contains(anchorEl)) {
        setSelBar(null)
        return
      }
      // 内嵌块编辑器由 blockeditor.ts 自行维护底部选区胶囊，避免双胶囊叠加
      if (anchorEl.closest('.sw-be, .sw-ap-ctx, .sw-ap-polish, .sw-sel-fab, .sw-ap-node-bar, .sw-ap-findbar') != null) {
        setSelBar(null)
        return
      }
      if (focusEl != null && focusEl.closest('.sw-be') != null) {
        setSelBar(null)
        return
      }
      const host = anchorEl.closest<HTMLElement>('[data-node-id]')
      const focusHost = focusEl?.closest<HTMLElement>('[data-node-id]') ?? host
      if (host == null || !canvas.contains(host)) {
        setSelBar(null)
        return
      }
      const nodeId = host.getAttribute('data-node-id') ?? ''
      const focusNodeId = focusHost?.getAttribute('data-node-id') ?? nodeId
      if (nodeId === '' || nodeId === '__cover__' || focusNodeId !== nodeId) {
        setSelBar(null)
        return
      }
      const st = dataRef.current?.nodeStates[nodeId]
      if (st == null || !st.isText) {
        setSelBar(null)
        return
      }
      if (selHideTimerRef.current != null) {
        clearTimeout(selHideTimerRef.current)
        selHideTimerRef.current = null
      }
      lastSelectionRef.current = { text: rawText, scopeId: nodeId, at: Date.now() }
      setSelBar((prev) => (prev != null && prev.nodeId === nodeId && prev.text === rawText ? prev : { nodeId, text: rawText }))
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      if (selHideTimerRef.current != null) {
        clearTimeout(selHideTimerRef.current)
        selHideTimerRef.current = null
      }
    }
  }, [])

  // 切换行内编辑节点时清理外部选区胶囊
  useEffect(() => {
    clearSelectionTracking()
  }, [activeDraftKey])

  // 软键盘弹出时将底部选区胶囊自动贴紧 visualViewport 底部上方
  useEffect(() => {
    if (selBar == null || typeof window === 'undefined' || window.visualViewport == null) {
      setKbBottomOffset(0)
      return
    }
    const vv = window.visualViewport
    const sync = (): void => {
      setKbBottomOffset(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)))
    }
    sync()
    vv.addEventListener('resize', sync)
    vv.addEventListener('scroll', sync)
    return () => {
      vv.removeEventListener('resize', sync)
      vv.removeEventListener('scroll', sync)
    }
  }, [selBar != null])

  const openPolishPanel = (x: number, y: number, nodeId: string, selectedText: string, isPartial = false): void => {
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    const clean = selectedText.trim()
    if (clean === '') return
    setCtxMenu(null)
    clearSelectionTracking()
    setPolishPanel({ x, y, nodeId, selectedText: clean, isPartial })
  }

  const replaceNormalizedInMd = (rawMd: string, needle: string, replacement: string): string | null => {
    const directIdx = rawMd.indexOf(needle)
    if (directIdx >= 0) return rawMd.slice(0, directIdx) + replacement + rawMd.slice(directIdx + needle.length)
    // 忽略 ** / 〖粗〗 / * / <u> / ~~ 等行内标记映射回原文区间
    let clean = ''
    const map: number[] = []
    let i = 0
    while (i < rawMd.length) {
      if (rawMd.startsWith('〖粗〗', i) || rawMd.startsWith('【粗】', i)) { i += 3; continue }
      if (rawMd.startsWith('〖/粗〗', i) || rawMd.startsWith('【/粗】', i)) { i += 4; continue }
      if (rawMd.startsWith('**', i) || rawMd.startsWith('~~', i) || rawMd.startsWith('__', i)) { i += 2; continue }
      if (rawMd.startsWith('<u>', i)) { i += 3; continue }
      if (rawMd.startsWith('</u>', i)) { i += 4; continue }
      if (rawMd[i] === '*') { i += 1; continue }
      clean += rawMd[i]
      map.push(i)
      i += 1
    }
    const cleanNeedle = needle.replace(/\s+/g, ' ').trim()
    let hit = clean.indexOf(needle)
    let hitLen = needle.length
    if (hit < 0 && cleanNeedle !== '') {
      hit = clean.indexOf(cleanNeedle)
      hitLen = cleanNeedle.length
    }
    if (hit < 0 || hit + hitLen - 1 >= map.length) return null
    const startRaw = map[hit]
    const endRaw = map[hit + hitLen - 1] + 1
    return rawMd.slice(0, startRaw) + replacement + rawMd.slice(endRaw)
  }

  const applyPolishResult = async (resultText: string): Promise<void> => {
    if (polishPanel == null) return
    const { nodeId, selectedText } = polishPanel
    const st = data?.nodeStates[nodeId]
    if (st == null || !st.isText) return
    let baseMd = ''
    const existing = draftsRef.current[nodeId]
    if (existing != null && existing.kind === 'node' && !existing.loading) {
      baseMd = existing.md
    } else {
      const j = await apiGet<{ ok?: boolean; text?: string; error?: string }>(
        API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(nodeId) + '&full=1',
      )
      if (j.ok !== true || typeof j.text !== 'string') {
        throw new Error(String(j.error ?? '读取节点原文失败'))
      }
      baseMd = j.text
      const initDraft: NodeDraft = {
        kind: 'node',
        key: nodeId,
        nodeId,
        title: st.title,
        headingNum: st.headingNum,
        md: baseMd,
        origMd: baseMd,
        note: '',
        focusQuery: '',
        focusSeq: 0,
        loading: false,
        err: '',
        imgBusy: false,
        tblEdit: null,
        insertTableTarget: null,
      }
      draftsRef.current = { ...draftsRef.current, [nodeId]: initDraft }
      setDrafts((prev) => ({ ...prev, [nodeId]: initDraft }))
    }
    const nextMd = replaceNormalizedInMd(baseMd, selectedText, resultText)
    if (nextMd == null) {
      throw new Error('未能在源文档中精确定位选中片段，请尝试框选连续正文后重试')
    }
    setViewMode('edit')
    setActiveDraftKey(nodeId)
    updateDraftMd(nodeId, nextMd, true)
    setPolishPanel(null)
    props.toast('已采纳润色结果到草稿池（可 Ctrl+Z 撤回或点「全部保存」）')
  }

  const handleInlineUploadImage = async (nodeId: string, file: File, target: BlockImageUploadTarget): Promise<void> => {
    const curDraft = draftsRef.current[nodeId]
    if (curDraft == null || curDraft.kind !== 'node') return
    setDrafts((prev) => {
      const c = prev[nodeId]
      return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, imgBusy: true, err: '' } } : prev
    })
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(new Error('读取图片失败'))
        reader.readAsDataURL(file)
      })
      const j = await apiPost<{ ok?: boolean; relPath?: string; error?: string }>(API + '/unit/editor-image', {
        dialog: props.dir,
        id: nodeId,
        data: dataUrl,
        name: file.name,
      })
      if (j.ok !== true || !j.relPath) {
        setDrafts((prev) => {
          const c = prev[nodeId]
          return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, imgBusy: false, err: String(j.error ?? '上传图片失败') } } : prev
        })
        return
      }
      const alt = file.name.replace(/\.[^.]+$/, '')
      const imgMd = '![' + alt + '](' + j.relPath + ')'
      const latest = draftsRef.current[nodeId]
      if (latest?.kind === 'node') {
        const nextMd = target.mode === 'replace'
          ? replaceBlockSlice(latest.md, target.block, imgMd)
          : insertBlockAfter(latest.md, target.block, imgMd)
        updateDraftMd(nodeId, nextMd)
      }
      setDrafts((prev) => {
        const c = prev[nodeId]
        return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, imgBusy: false } } : prev
      })
    } catch (e) {
      setDrafts((prev) => {
        const c = prev[nodeId]
        return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, imgBusy: false, err: e instanceof Error ? e.message : String(e) } } : prev
      })
    }
  }

  const ensureNodeDraftLoaded = async (nodeId: string): Promise<NodeDraft | null> => {
    const syncDraft = ensureNodeDraftSync(nodeId)
    if (syncDraft != null) return syncDraft
    const existing = draftsRef.current[nodeId]
    if (existing != null && existing.kind === 'node' && !existing.loading) return existing
    const st = dataRef.current?.nodeStates[nodeId]
    if (st == null || !st.isText) return null
    try {
      const j = await apiGet<{ ok?: boolean; text?: string; error?: string }>(
        API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(nodeId) + '&full=1',
      )
      if (j.ok !== true || typeof j.text !== 'string') {
        props.toast('读取节点正文失败：' + String(j.error ?? '未知错误'))
        return null
      }
      const created: NodeDraft = {
        kind: 'node',
        key: nodeId,
        nodeId,
        title: st.title,
        headingNum: st.headingNum,
        md: j.text,
        origMd: j.text,
        note: '',
        focusQuery: '',
        focusSeq: 0,
        loading: false,
        err: '',
        imgBusy: false,
        tblEdit: null,
        insertTableTarget: null,
      }
      draftsRef.current = { ...draftsRef.current, [nodeId]: created }
      setDrafts((prev) => ({ ...prev, [nodeId]: created }))
      return created
    } catch (e) {
      props.toast('读取节点正文失败：' + (e instanceof Error ? e.message : String(e)))
      return null
    }
  }

  const findPlainMatchRangeInMd = (raw: string, needle: string): [number, number] | null => {
    const cleanNeedle = needle.trim()
    if (cleanNeedle === '') return null
    const direct = raw.indexOf(cleanNeedle)
    if (direct >= 0) return [direct, direct + cleanNeedle.length]
    let clean = ''
    const map: number[] = []
    let i = 0
    while (i < raw.length) {
      if (raw.startsWith('〖粗〗', i) || raw.startsWith('【粗】', i)) { i += 3; continue }
      if (raw.startsWith('〖/粗〗', i) || raw.startsWith('【/粗】', i)) { i += 4; continue }
      if (raw.startsWith('**', i) || raw.startsWith('~~', i) || raw.startsWith('__', i)) { i += 2; continue }
      if (raw.startsWith('<u>', i)) { i += 3; continue }
      if (raw.startsWith('</u>', i)) { i += 4; continue }
      if (raw[i] === '*') { i += 1; continue }
      clean += raw[i]
      map.push(i)
      i += 1
    }
    const hit = clean.indexOf(cleanNeedle)
    if (hit < 0 || hit + cleanNeedle.length - 1 >= map.length) return null
    return [map[hit], map[hit + cleanNeedle.length - 1] + 1]
  }

  const modifyPageBreakDirective = async (
    nodeId: string,
    ordinal: number,
    action: 'delete' | 'landscape' | 'portrait',
  ): Promise<void> => {
    if (nodeId === '') return
    const d = await ensureNodeDraftLoaded(nodeId)
    if (d == null) return
    const blks = parseEditableBlocks(d.md)
    let seen = 0
    let targetIdx = -1
    for (let i = 0; i < blks.length; i += 1) {
      if (blks[i].kind === 'pagebreak' || blks[i].kind === 'orientation') {
        if (seen === ordinal) { targetIdx = i; break }
        seen += 1
      }
    }
    if (targetIdx < 0) {
      props.toast('未定位到对应分节指令，请直接进入该节编辑')
      return
    }
    const targetBlk = blks[targetIdx]
    const nextMd = action === 'delete'
      ? removeDirectiveBlockSmart(d.md, blks, targetIdx).next
      : replaceBlockSlice(d.md, targetBlk, '<!-- orientation: ' + action + ' -->')
    if (nextMd === d.md) return
    if (activeDraftKey === nodeId) {
      frozenDraftRef.current = null
      setActiveEditBlock(null)
      setActiveDraftKey('')
    }
    updateDraftMd(nodeId, nextMd, true)
    props.toast(
      action === 'delete'
        ? '已删除该处分节/分页符（Ctrl+Z 可撤回）'
        : (action === 'landscape' ? '已切换下页为横向 (A4 横)（Ctrl+Z 可撤回）' : '已切换下页为纵向 (A4 纵)（Ctrl+Z 可撤回）'),
    )
  }

  const insertPageGapDirective = async (
    nextPg: BodyPage,
    directive: string,
    toastMsg: string,
  ): Promise<void> => {
    const firstWithNode = nextPg.items.find((it) => it.sourceNodeId != null && it.sourceNodeId !== '')
    const targetNodeId = firstWithNode?.sourceNodeId ?? ''
    if (targetNodeId === '') {
      props.toast('当前页未关联可编辑节点')
      return
    }
    const d = await ensureNodeDraftLoaded(targetNodeId)
    if (d == null) return
    const eol = d.md.includes('\r\n') ? '\r\n' : '\n'
    const sep = eol + eol
    const blks = parseEditableBlocks(d.md)
    let nextMd: string | null = null

    const anchorItem = nextPg.items.find((it) => it.sourceNodeId === targetNodeId && !(it.kind === 'para' && it.continued === true))
    if (anchorItem != null) {
      if (anchorItem.kind === 'heading' && anchorItem.isNodeHeading === true) {
        nextMd = d.md.trimStart().startsWith(directive) ? d.md : (directive + sep + d.md.replace(/^(?:\r?\n)+/, ''))
      } else if (anchorItem.kind === 'para' || anchorItem.kind === 'heading') {
        const needle = anchorItem.text.trim().slice(0, 36)
        const hit = blks.find((b) => (b.kind === 'paragraph' || b.kind === 'heading') && findPlainMatchRangeInMd(b.text, needle) != null)
        if (hit != null) nextMd = wrapBlockWithDirectives(d.md, hit, directive)
      } else if (anchorItem.kind === 'image') {
        const hit = blks.find((b) => b.kind === 'image' && b.path === anchorItem.path)
        if (hit != null) nextMd = wrapBlockWithDirectives(d.md, hit, directive)
      } else if (anchorItem.kind === 'table') {
        const firstCell = (anchorItem.rows[0]?.[0] ?? anchorItem.rows[1]?.[0] ?? '').trim().slice(0, 24)
        const hit = blks.find((b) => b.kind === 'table' && (firstCell === '' || b.headers.some((c) => c.includes(firstCell)) || b.rows.some((r) => r.some((c) => c.includes(firstCell)))))
        if (hit != null) nextMd = wrapBlockWithDirectives(d.md, hit, directive)
      }
    } else {
      const contPara = nextPg.items.find((it) => it.sourceNodeId === targetNodeId && it.kind === 'para' && it.continued === true)
      if (contPara != null && contPara.kind === 'para') {
        const needle = contPara.text.trim().slice(0, 28)
        for (const b of blks) {
          if (b.kind !== 'paragraph') continue
          const range = findPlainMatchRangeInMd(b.text, needle)
          if (range != null) {
            if (range[0] > 0) {
              const style: BlockStyleMeta = {
                font: b.font, size: b.size, align: b.align,
                firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color,
              }
              const splitMd = splitParagraphWithDirectives(style, b.text.slice(0, range[0]), '', b.text.slice(range[0]), directive, undefined, eol)
              nextMd = replaceBlockSlice(d.md, b, splitMd)
            } else {
              nextMd = wrapBlockWithDirectives(d.md, b, directive)
            }
            break
          }
        }
      }
    }
    if (nextMd == null) {
      nextMd = d.md.trimStart().startsWith(directive) ? d.md : (directive + sep + d.md.replace(/^(?:\r?\n)+/, ''))
    }
    if (nextMd === d.md) return
    if (activeDraftKey === targetNodeId) {
      frozenDraftRef.current = null
      setActiveEditBlock(null)
      setActiveDraftKey('')
    }
    setTouchedGapPage(null)
    updateDraftMd(targetNodeId, nextMd, true)
    props.toast(toastMsg + '（Ctrl+Z 可撤回）')
  }

  const applyStaticCtxDirective = async (
    nodeId: string,
    selectedText: string,
    blockText: string,
    beforeDir: string,
    afterDir?: string,
    toastMsg = '已插入分节符',
  ): Promise<void> => {
    const d = await ensureNodeDraftLoaded(nodeId)
    if (d == null) return
    const eol = d.md.includes('\r\n') ? '\r\n' : '\n'
    const sep = eol + eol
    const blks = parseEditableBlocks(d.md)
    const cleanSel = selectedText.trim()
    let nextMd: string | null = null

    if (cleanSel !== '') {
      for (const b of blks) {
        if (b.kind === 'paragraph') {
          const hit = findPlainMatchRangeInMd(b.text, cleanSel)
          if (hit != null) {
            const style: BlockStyleMeta = {
              font: b.font, size: b.size, align: b.align,
              firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color,
            }
            const splitMd = splitParagraphWithDirectives(
              style,
              b.text.slice(0, hit[0]),
              b.text.slice(hit[0], hit[1]),
              b.text.slice(hit[1]),
              beforeDir,
              afterDir,
              eol,
            )
            nextMd = replaceBlockSlice(d.md, b, splitMd)
            break
          }
        } else if ((b.kind === 'heading' || b.kind === 'caption') && findPlainMatchRangeInMd(b.text, cleanSel) != null) {
          nextMd = wrapBlockWithDirectives(d.md, b, beforeDir, afterDir)
          break
        }
      }
    } else if (blockText.trim() !== '') {
      const needle = blockText.trim().slice(0, 36)
      const hit = blks.find((b) => (b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'caption') && findPlainMatchRangeInMd(b.text, needle) != null)
      if (hit != null) nextMd = wrapBlockWithDirectives(d.md, hit, beforeDir, afterDir)
    }

    if (nextMd == null) {
      const trimmed = d.md.trim()
      nextMd = (trimmed.startsWith(beforeDir) ? '' : beforeDir + sep)
        + trimmed
        + (afterDir != null && afterDir !== '' && !trimmed.endsWith(afterDir) ? sep + afterDir : '')
    }
    if (nextMd === d.md) return
    if (activeDraftKey === nodeId) {
      frozenDraftRef.current = null
      setActiveEditBlock(null)
      setActiveDraftKey('')
    }
    updateDraftMd(nodeId, nextMd, true)
    props.toast(toastMsg + '（Ctrl+Z 可撤回）')
  }

  const effectiveSpec = useMemo<DocPreviewSpec | null>(() => {
    if (data == null) return null
    const sources = data.nodeSources ?? {}
    const hasSources = Object.keys(sources).length > 0
    const readyDrafts = new Map<string, NodeDraft>()
    for (const d of Object.values(drafts)) {
      if (d.kind === 'node' && !d.loading) {
        readyDrafts.set(d.nodeId, d)
      }
    }
    if (!hasSources && readyDrafts.size === 0) return data.spec

    const nextBlocks: DocPreviewBlock[] = []
    const srcBlocks = data.spec.blocks
    const projectedRefs: DocPreviewBlock[][] = []
    let i = 0
    while (i < srcBlocks.length) {
      const blk = srcBlocks[i]
      const nid = blk.sourceNodeId ?? ''
      const draftItem = nid !== '' ? readyDrafts.get(nid) : undefined
      const preloadedMd = nid !== '' && typeof sources[nid] === 'string' ? sources[nid] : null
      if (nid !== '' && (draftItem != null || preloadedMd != null)) {
        const span: DocPreviewBlock[] = []
        while (i < srcBlocks.length && srcBlocks[i].sourceNodeId === nid) {
          span.push(srcBlocks[i])
          i += 1
        }
        const liveMd = draftItem != null ? draftItem.md : preloadedMd!
        let projMd = liveMd
        const frozen = frozenDraftRef.current
        if (
          activeEditBlock != null
          && activeEditBlock.nodeId === nid
          && frozen != null
          && frozen.nodeId === nid
        ) {
          if (liveMd === frozen.md) {
            projMd = frozen.md
          } else {
            const nextCount = parseEditableBlocks(liveMd).length
            if (nextCount === frozen.blockCount) {
              // 单块持续打字且块数未变：冻结分页骨架，消除敲字闪跳与全量重排开销
              projMd = frozen.md
            } else {
              // 块数变化（插段/删块/合并/插入分节符）：立即解冻并平滑重排
              frozenDraftRef.current = {
                nodeId: nid,
                blockIdx: activeEditBlock.blockIdx,
                md: liveMd,
                blockCount: nextCount,
              }
              projMd = liveMd
            }
          }
        }
        const cached = projectionCacheRef.current.get(nid)
        let projected: DocPreviewBlock[]
        if (cached != null && cached.md === projMd && cached.origFirst === span[0]) {
          projected = cached.blocks
        } else {
          const title = draftItem?.title ?? data.nodeStates[nid]?.title ?? (span[0]?.sourceTitle ?? '')
          projected = projectNodeMdToPreviewBlocks(nid, title, projMd, span, parseTableMerges)
          projectionCacheRef.current.set(nid, { md: projMd, origFirst: span[0], blocks: projected })
        }
        projectedRefs.push(projected)
        nextBlocks.push(...projected)
        continue
      }
      nextBlocks.push(blk)
      i += 1
    }
    const prevEff = lastEffectiveSpecRef.current
    if (
      prevEff != null
      && prevEff.baseSpec === data.spec
      && prevEff.blockCount === nextBlocks.length
      && prevEff.projectedRefs.length === projectedRefs.length
    ) {
      let same = true
      for (let k = 0; k < projectedRefs.length; k += 1) {
        if (projectedRefs[k] !== prevEff.projectedRefs[k]) {
          same = false
          break
        }
      }
      if (same) return prevEff.spec
    }
    const builtSpec: DocPreviewSpec = { ...data.spec, blocks: nextBlocks }
    lastEffectiveSpecRef.current = {
      baseSpec: data.spec,
      projectedRefs,
      blockCount: nextBlocks.length,
      spec: builtSpec,
    }
    return builtSpec
  }, [data, drafts, activeEditBlock])

  const { pages, pageByNodeId } = useMemo(() => {
    if (data == null || effectiveSpec == null) return { pages: [] as SimPage[], pageByNodeId: new Map<string, number>() }
    return paginateDocPreview(effectiveSpec, data.tocItems, data.nodeStates, data.coverPreviewLines, props.dir, docFormat)
  }, [data, effectiveSpec, props.dir, docFormat])

  const tocMeta = useMemo(() => buildTocTreeMeta(data?.tocItems ?? []), [data?.tocItems])

  // 初始打开预览时，默认折叠 3 级及以上深层分支（1–3 级默认展开可见，4 级及更深子标题按需展开）
  useEffect(() => {
    if (data == null || data.tocItems.length === 0 || tocCollapseInitRef.current) return
    tocCollapseInitRef.current = true
    const initCollapsed = new Set<string>()
    for (const it of data.tocItems) {
      if (it.level >= 3 && tocMeta.hasChildrenSet.has(it.id)) {
        initCollapsed.add(it.id)
      }
    }
    setCollapsedToc(initCollapsed)
  }, [data, tocMeta])

  const toggleTocBranch = (id: string): void => {
    setCollapsedToc((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const tocCollapseState = useMemo(() => {
    const items = data?.tocItems ?? []
    let hasCollapsedL1 = false
    let hasAnyCollapsed = false
    let hasExpandedL2Plus = false
    let hasExpandedL1Plus = false
    let hasL2WithChildren = false
    for (const it of items) {
      if (!tocMeta.hasChildrenSet.has(it.id)) continue
      const isCollapsed = collapsedToc.has(it.id)
      if (isCollapsed) {
        hasAnyCollapsed = true
        if (it.level === 1) hasCollapsedL1 = true
      } else {
        if (it.level >= 1) hasExpandedL1Plus = true
        if (it.level >= 2) hasExpandedL2Plus = true
      }
      if (it.level >= 2) hasL2WithChildren = true
    }
    return { hasCollapsedL1, hasAnyCollapsed, hasExpandedL2Plus, hasExpandedL1Plus, hasL2WithChildren }
  }, [data?.tocItems, tocMeta, collapsedToc])

  const expandTocStep = (): void => {
    if (data == null) return
    if (tocCollapseState.hasCollapsedL1) {
      setCollapsedToc((prev) => {
        const next = new Set(prev)
        for (const it of data.tocItems) {
          if (it.level === 1) next.delete(it.id)
        }
        return next
      })
      return
    }
    setCollapsedToc(new Set())
  }

  const collapseTocStep = (): void => {
    if (data == null) return
    const minLevel = tocCollapseState.hasExpandedL2Plus ? 2 : 1
    setCollapsedToc((prev) => {
      const next = new Set(prev)
      for (const it of data.tocItems) {
        if (it.level >= minLevel && tocMeta.hasChildrenSet.has(it.id)) {
          next.add(it.id)
        }
      }
      return next
    })
  }

  const expandTocAncestors = (id: string): void => {
    const ancestors: string[] = []
    let cur = tocMeta.parentById.get(id) ?? null
    const seen = new Set<string>()
    while (cur != null && !seen.has(cur)) {
      seen.add(cur)
      ancestors.push(cur)
      cur = tocMeta.parentById.get(cur) ?? null
    }
    if (ancestors.length === 0) return
    setCollapsedToc((prev) => {
      let changed = false
      for (const a of ancestors) {
        if (prev.has(a)) { changed = true; break }
      }
      if (!changed) return prev
      const next = new Set(prev)
      for (const a of ancestors) next.delete(a)
      return next
    })
  }

  const isTocHiddenByAncestor = (id: string): boolean => {
    let cur = tocMeta.parentById.get(id) ?? null
    const seen = new Set<string>()
    while (cur != null && !seen.has(cur)) {
      seen.add(cur)
      if (collapsedToc.has(cur)) return true
      cur = tocMeta.parentById.get(cur) ?? null
    }
    return false
  }

  const totalPages = pages.length

  // 监听合稿预览容器/视口宽度：<=1199px 切换为浮层目录抽屉并默认收起，旋转回宽屏自动恢复侧栏模式
  useEffect(() => {
    const syncCompact = (): void => {
      const w = dialogRef.current?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280)
      const compact = w > 0 && w <= 1199
      setTocDrawerMode(compact)
      if (compact && !tocDrawerPrevRef.current) setTocOpen(false)
      tocDrawerPrevRef.current = compact
    }
    syncCompact()
    const el = dialogRef.current
    if (el != null && typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(syncCompact)
      ro.observe(el)
      return () => { ro.disconnect() }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', syncCompact)
      return () => { window.removeEventListener('resize', syncCompact) }
    }
    return undefined
  }, [])

  // 初始打开时，如果视口/容器小于 A4 纸宽（约 820px）则自动按屏宽计算初始缩放比例
  useEffect(() => {
    const el = canvasRef.current
    const viewportW = el?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0)
    if (viewportW > 0 && viewportW < 820) {
      fitWidthModeRef.current = true
      setZoom(calcMobileFitZoom(viewportW))
      return
    }
    if (el == null) return
    const avail = el.clientWidth - 48
    if (avail > 200 && avail < A4_W) {
      fitWidthModeRef.current = true
      setZoom(Math.max(0.35, Math.min(1, Math.floor((avail / A4_W) * 100) / 100)))
    }
  }, [loading])

  // 逐层 Esc 关闭 + 全局跨块 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z 撤销重做 + Ctrl+S 全部保存（捕获阶段防 contentEditable 原生撤销/宿主截胡）
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (editNode != null || editCoverOpen || svgEditTarget != null || props.suspended === true) return
      const anyTblModal = Object.values(draftsRef.current).some(
        (d) => d.tblEdit != null || (d.kind === 'node' && d.insertTableTarget != null),
      )
      if (anyTblModal) return
      const k = shortcutKeyOf(e)
      if (isModKey(e)) {
        const tag = ((e.target as HTMLElement | null)?.tagName ?? '').toUpperCase()
        const isPlainInput = tag === 'INPUT' || tag === 'TEXTAREA'
        if (!isPlainInput && k === 'z' && !e.shiftKey) {
          activeEditorFlushRef.current?.()
          flushPendingDraftSync()
          if (undoStackRef.current.length > 0) {
            e.preventDefault()
            e.stopPropagation()
            performUndo()
            return
          }
        }
        if (!isPlainInput && ((k === 'y' && !e.shiftKey) || (k === 'z' && e.shiftKey)) && redoStackRef.current.length > 0) {
          e.preventDefault()
          e.stopPropagation()
          performRedo()
          return
        }
        if (k === 'f' && !e.shiftKey) {
          e.preventDefault()
          e.stopPropagation()
          setFindOpen(true)
          setFindReplaceOpen(false)
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => { findInRef.current?.focus(); findInRef.current?.select() })
          }
          return
        }
        if (k === 'h' && !e.shiftKey) {
          e.preventDefault()
          e.stopPropagation()
          setFindOpen(true)
          setFindReplaceOpen(true)
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              if (findQueryRef.current === '') {
                findInRef.current?.focus()
                findInRef.current?.select()
              } else {
                replaceInRef.current?.focus()
                replaceInRef.current?.select()
              }
            })
          }
          return
        }
        if (k === 's' && !e.shiftKey && saveNoteModal == null) {
          e.preventDefault()
          e.stopPropagation()
          activeEditorFlushRef.current?.()
          flushPendingDraftSync()
          requestSaveAllDrafts()
          return
        }
      }
      if (k !== 'escape') return
      e.preventDefault()
      e.stopPropagation()
      if (editingTitle != null) { if (!editingTitle.saving) setEditingTitle(null); return }
      if (findReplaceConfirm != null) { if (!findReplaceBusy) setFindReplaceConfirm(null); return }
      if (saveNoteModal != null) { if (!savingAll) setSaveNoteModal(null); return }
      if (closeGuardOpen) { setCloseGuardOpen(false); return }
      if (polishPanel != null) { setPolishPanel(null); return }
      if (ctxMenu != null) { setCtxMenu(null); return }
      if (warnOpen) { setWarnOpen(false); return }
      if (findOpen) { setFindOpen(false); setFindReplaceOpen(false); return }
      if (tocDrawerMode && tocOpen) { setTocOpen(false); return }
      if (activeEditBlock != null) { exitActiveBlockEdit(); return }
      if (activeDraftKey !== '') { setActiveDraftKey(''); return }
      if (activeStaticNodeId !== '') { setActiveStaticNodeId(''); return }
      if (!isMobile && fullscreen) { setFullscreen(false); return }
      requestClosePreview()
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [ctxMenu, warnOpen, polishPanel, closeGuardOpen, saveNoteModal, editingTitle, findOpen, tocDrawerMode, tocOpen, findReplaceConfirm, findReplaceBusy, editNode, editCoverOpen, svgEditTarget, activeEditBlock, activeDraftKey, activeStaticNodeId, isMobile, fullscreen, dirtyCount, savingAll, props.suspended, props.onClose])

  // 点击空白处收起右键菜单 / 提醒下拉，并对右键菜单按真实渲染尺寸做视口安全区夹紧
  useEffect(() => {
    if ((ctxMenu == null && !warnOpen) || typeof document === 'undefined') return
    if (ctxMenu != null) {
      const el = ctxMenuRef.current
      if (el != null) {
        const r = el.getBoundingClientRect()
        const pos = clampCtxMenuPos(ctxMenu.x, ctxMenu.y, Math.ceil(r.width), Math.ceil(r.height))
        el.style.left = String(pos.left) + 'px'
        el.style.top = String(pos.top) + 'px'
      }
    }
    const onDown = (e: MouseEvent): void => {
      const t = e.target as HTMLElement | null
      if (ctxMenu != null && t?.closest('.sw-ap-ctx') == null) setCtxMenu(null)
      if (warnOpen && t?.closest('.sw-ap-warnwrap') == null && t?.closest('.sw-ap-warndrop') == null) setWarnOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => { document.removeEventListener('mousedown', onDown) }
  }, [ctxMenu, warnOpen])

  // 双指捏合缩放提交新纸页尺寸后，同步恢复保持双指中心稳定的滚动位置
  useLayoutEffect(() => {
    const target = pendingPinchScrollRef.current
    const el = canvasRef.current
    if (target == null || el == null) return
    pendingPinchScrollRef.current = null
    el.scrollLeft = target.scrollLeft
    el.scrollTop = target.scrollTop
  }, [zoom])

  // Ctrl + 滚轮平滑缩放
  useEffect(() => {
    const el = canvasRef.current
    if (el == null) return
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const delta = e.deltaY < 0 ? 0.1 : -0.1
      fitWidthModeRef.current = false
      setZoom((z) => clampPreviewZoom(z + delta, PREVIEW_ZOOM_MIN, PREVIEW_ZOOM_MAX))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => { el.removeEventListener('wheel', onWheel) }
  }, [loading])

  // 双指捏合缩放：仅在 touches.length === 2 时介入并阻止整页 WebView 缩放，单指完全放行给原生惯性滚动
  useEffect(() => {
    const el = canvasRef.current
    if (el == null) return
    let pinch: {
      startDist: number
      startZoom: number
      startScrollLeft: number
      startScrollTop: number
      startMidX: number
      startMidY: number
    } | null = null
    let rafId: number | null = null
    let pending: { zoom: number; scrollLeft: number; scrollTop: number } | null = null

    const flushPinch = (): void => {
      rafId = null
      const p = pending
      if (p == null) return
      pending = null
      if (Math.abs(p.zoom - zoomRef.current) >= 0.005) {
        pendingPinchScrollRef.current = { scrollLeft: p.scrollLeft, scrollTop: p.scrollTop }
        setZoom(p.zoom)
      } else {
        el.scrollLeft = p.scrollLeft
        el.scrollTop = p.scrollTop
      }
    }

    const endPinch = (): void => {
      pinch = null
      pending = null
      if (rafId != null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
        rafId = null
      }
    }

    const beginPinch = (e: TouchEvent): void => {
      const { dist, midX, midY } = touchPairMetrics(e.touches[0], e.touches[1])
      if (dist < 10) return
      fitWidthModeRef.current = false
      pinch = {
        startDist: dist,
        startZoom: zoomRef.current,
        startScrollLeft: el.scrollLeft,
        startScrollTop: el.scrollTop,
        startMidX: midX,
        startMidY: midY,
      }
    }

    const onTouchStart = (e: TouchEvent): void => {
      if (e.touches.length === 2) {
        beginPinch(e)
      } else if (pinch != null) {
        endPinch()
      }
    }

    const onTouchMove = (e: TouchEvent): void => {
      if (e.touches.length !== 2) {
        if (pinch != null) endPinch()
        return
      }
      if (pinch == null) beginPinch(e)
      if (pinch == null) return
      e.preventDefault()
      const { dist, midX, midY } = touchPairMetrics(e.touches[0], e.touches[1])
      const rect = el.getBoundingClientRect()
      pending = calcPinchZoomState({
        startDist: pinch.startDist,
        currentDist: dist,
        startZoom: pinch.startZoom,
        startScrollLeft: pinch.startScrollLeft,
        startScrollTop: pinch.startScrollTop,
        startMidX: pinch.startMidX,
        startMidY: pinch.startMidY,
        currentMidX: midX,
        currentMidY: midY,
        containerLeft: rect.left,
        containerTop: rect.top,
        minZoom: PREVIEW_ZOOM_MIN,
        maxZoom: PREVIEW_ZOOM_MAX,
      })
      if (rafId == null) {
        if (typeof requestAnimationFrame === 'function') {
          rafId = requestAnimationFrame(flushPinch)
        } else {
          flushPinch()
        }
      }
    }

    const onTouchEnd = (e: TouchEvent): void => {
      if (e.touches.length < 2) endPinch()
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    el.addEventListener('touchcancel', endPinch, { passive: true })
    return () => {
      endPinch()
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', endPinch)
    }
  }, [loading])

  // 滚动联动当前页码与可视范围懒渲染（多页并排时完整覆盖视口内整行纸页，杜绝空白占位）
  const syncScrollState = (): void => {
    const box = canvasRef.current
    if (box == null || totalPages === 0) return
    const boxRect = box.getBoundingClientRect()
    const midY = boxRect.top + boxRect.height * 0.35
    const bufferPx = layout === 'multi' ? 1200 : 900
    let bestPage = 1
    let bestDist = Infinity
    let minVis = totalPages - 1
    let maxVis = 0
    for (let i = 0; i < totalPages; i += 1) {
      const el = pageRefs.current.get(i + 1)
      if (el == null) continue
      const r = el.getBoundingClientRect()
      if (r.bottom >= boxRect.top - bufferPx && r.top <= boxRect.bottom + bufferPx) {
        if (i < minVis) minVis = i
        if (i > maxVis) maxVis = i
      }
      const dist = Math.abs((r.top + r.bottom) / 2 - midY)
      if (dist < bestDist) {
        bestDist = dist
        bestPage = i + 1
      }
    }
    setCurPage(bestPage)
    setPageInput(String(bestPage))
    if (minVis <= maxVis) {
      const pad = layout === 'multi' ? 4 : 2
      const s = Math.max(0, minVis - pad)
      const e = Math.min(totalPages - 1, maxVis + pad)
      setVisRange((prev) => (prev.start === s && prev.end === e ? prev : { start: s, end: e }))
    }
  }

  useEffect(() => {
    syncScrollState()
    if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(() => syncScrollState())
      return () => {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
      }
    }
  }, [totalPages, zoom, layout, tocOpen])

  const fitWidth = (targetLayout: PreviewLayoutMode = layout): void => {
    const el = canvasRef.current
    if (el == null) return
    const cols = targetLayout === 'multi' ? 2 : 1
    const avail = el.clientWidth - 48 - (cols - 1) * 18
    const maxZ = targetLayout === 'multi' ? 0.85 : 1.0
    const next = Math.max(0.35, Math.min(maxZ, Math.floor((avail / (A4_W * cols)) * 100) / 100))
    fitWidthModeRef.current = true
    setZoom(next)
  }

  // 全屏切换后在下一帧重测容器宽度：若处于适宽模式则自动重算缩放，并同步可视页范围
  useEffect(() => {
    if (typeof requestAnimationFrame !== 'function') return
    const id = requestAnimationFrame(() => {
      if (fitWidthModeRef.current) fitWidth(layout)
      syncScrollState()
    })
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
    }
  }, [isFullscreen])

  const switchLayout = (next: PreviewLayoutMode): void => {
    setLayout(next)
    fitWidth(next)
  }

  const toggleWarnOpen = (): void => {
    setWarnOpen((prev) => {
      const next = !prev
      if (next && warnBtnRef.current != null) {
        const r = warnBtnRef.current.getBoundingClientRect()
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
        const dropW = Math.min(480, Math.floor(vw * 0.8))
        setWarnPos({
          top: Math.round(r.bottom + 6),
          left: Math.max(12, Math.min(Math.round(r.left), vw - dropW - 12)),
        })
      }
      return next
    })
  }

  const jumpToPage = (pNum: number): void => {
    const clamped = Math.max(1, Math.min(totalPages, Math.floor(pNum)))
    setCurPage(clamped)
    setPageInput(String(clamped))
    const spread = layout === 'multi' ? 6 : 4
    setVisRange({ start: Math.max(0, clamped - spread), end: Math.min(totalPages - 1, clamped + spread) })
    const el = pageRefs.current.get(clamped)
    if (el != null && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  const jumpToNode = (nodeId: string): void => {
    const pNum = pageByNodeId.get(nodeId)
    if (pNum == null) return
    expandTocAncestors(nodeId)
    jumpToPage(pNum)
    setHlNodeId(nodeId)
    if (hlTimerRef.current != null) clearTimeout(hlTimerRef.current)
    hlTimerRef.current = setTimeout(() => setHlNodeId(''), 2200)
  }

  const locateCommentInCanvas = (c: ProjectCommentView): void => {
    const cmtKey = c.roundId + ':' + c.itemId
    setFocusedCommentKey(cmtKey)
    const targetNodeId = c.unitIds.find((uid) => pageByNodeId.has(uid)) ?? c.unitIds[0] ?? ''
    if (targetNodeId === '' || !pageByNodeId.has(targetNodeId)) {
      props.toast('该批注未关联可定位的正文章节')
      return
    }
    jumpToNode(targetNodeId)
    setPulseCommentKey(cmtKey)
    if (cmtPulseTimerRef.current != null) clearTimeout(cmtPulseTimerRef.current)
    cmtPulseTimerRef.current = setTimeout(() => setPulseCommentKey(''), 1800)
    if (commentsDrawerMode) setCommentsOpen(false)
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        const host = canvasRef.current
        if (host == null) return
        const marks = host.querySelectorAll<HTMLElement>('[data-cmt-id]')
        for (const el of Array.from(marks)) {
          if (el.getAttribute('data-cmt-id') === cmtKey) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' })
            break
          }
        }
      }, 90)
    }
  }

  const focusCommentsForNode = (nodeId: string, specificKey?: string): void => {
    setCommentsOpen(true)
    const nodeList = openCommentsByNode.get(nodeId) ?? projectComments.filter((c) => c.unitIds.includes(nodeId))
    const target = specificKey != null
      ? projectComments.find((c) => (c.roundId + ':' + c.itemId) === specificKey)
      : nodeList[0]
    if (target == null) return
    const key = target.roundId + ':' + target.itemId
    if (cmtStatusFilter === 'open' && target.status === 'closed') setCmtStatusFilter('all')
    if (cmtStatusFilter === 'closed' && target.status !== 'closed') setCmtStatusFilter('all')
    if (cmtSourceFilter !== 'all' && commentSourceKey(target) !== cmtSourceFilter) setCmtSourceFilter('all')
    if (cmtQuery !== '') setCmtQuery('')
    setFocusedCommentKey(key)
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const card = cmtCardRefs.current.get(key)
          card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        })
      })
    }
  }

  const toggleProjectCommentStatus = async (c: ProjectCommentView): Promise<void> => {
    if (cmtBusyKey !== '') return
    const key = c.roundId + ':' + c.itemId
    const nextStatus: 'open' | 'closed' = c.status === 'closed' ? 'open' : 'closed'
    setCmtBusyKey(key)
    try {
      await updateProjectCommentStatus(props.dir, c.roundId, c.itemId, nextStatus)
      setProjectComments((prev) => prev.map((x) => (
        x.roundId === c.roundId && x.itemId === c.itemId ? { ...x, status: nextStatus } : x
      )))
      props.onRevisionChanged?.()
      props.toast(nextStatus === 'closed' ? '已标为已处理' : '已重新打开批注')
    } catch (e) {
      props.toast('更新批注失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setCmtBusyKey('')
    }
  }

  const deleteProjectCommentItem = async (c: ProjectCommentView): Promise<void> => {
    if (cmtBusyKey !== '') return
    const key = c.roundId + ':' + c.itemId
    setCmtBusyKey(key)
    try {
      await deleteProjectComment(props.dir, c.roundId, c.itemId)
      setProjectComments((prev) => prev.filter((x) => !(x.roundId === c.roundId && x.itemId === c.itemId)))
      setCmtDelConfirmKey('')
      props.onRevisionChanged?.()
      props.toast('已删除批注')
    } catch (e) {
      props.toast('删除批注失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setCmtBusyKey('')
    }
  }

  const jumpFromWarning = (msg: string): void => {
    setWarnOpen(false)
    if (data == null) return
    const m = /【([^】]+)】/.exec(msg)
    const key = m != null ? m[1] : ''
    const hit = data.tocItems.find((t) => (key !== '' && t.title === key) || msg.includes(t.id) || msg.includes(t.title))
    if (hit != null) jumpToNode(hit.id)
  }

  const openContextMenuForNode = (
    nodeId: string,
    clientX: number,
    clientY: number,
    blockText = '',
    selectedText?: string,
    pageOrientation: 'portrait' | 'landscape' = 'portrait',
    opts?: { fromToolbarMore?: boolean },
  ): void => {
    if (nodeId === '' || polishPanelRef.current != null) return
    const liveSel = selectedText != null
      ? selectedText
      : (typeof window !== 'undefined' ? (window.getSelection()?.toString() ?? '').trim() : '')
    const sel = resolvePolishTargetText(liveSel, lastSelectionRef.current, nodeId, '').text
    const pos = clampCtxMenuPos(clientX, clientY, 220, 300)
    setCtxMenu({
      x: pos.left,
      y: pos.top,
      nodeId,
      selectedText: sel,
      blockText,
      pageOrientation,
      fromToolbarMore: opts?.fromToolbarMore === true,
    })
  }

  const handleContextMenu = (e: { preventDefault(): void; clientX: number; clientY: number; target: unknown }): void => {
    const targetEl = e.target as HTMLElement | null
    const host = targetEl?.closest?.('[data-node-id]') as HTMLElement | null
    const nodeId = host?.getAttribute('data-node-id') ?? ''
    if (nodeId === '') return
    e.preventDefault()
    const sel = typeof window !== 'undefined' ? (window.getSelection()?.toString() ?? '').trim() : ''
    const blockText = (host?.textContent ?? '').trim()
    const pageEl = host?.closest?.('.sw-ap-page') as HTMLElement | null
    const pageOri: 'portrait' | 'landscape' = pageEl?.classList.contains('landscape') ? 'landscape' : 'portrait'
    openContextMenuForNode(nodeId, e.clientX, e.clientY, blockText, sel, pageOri)
  }

  /** 触控/编辑/审阅态章节浮动快捷操作条（✨ 润色 + ⋯ 复用右键菜单） */
  const renderPreviewNodeBar = (nodeId: string, fallbackText: string): unknown => {
    if (nodeId === '' || (!reviewMode && viewMode !== 'edit')) return null
    const st = data?.nodeStates[nodeId]
    const canPolish = st != null && st.isText
    const hasPartialSel = canPolish
      && selBar != null
      && selBar.nodeId === nodeId
      && selBar.text.trim() !== ''
      && selBar.text.trim() !== fallbackText.trim()
    return h('div', {
      className: 'sw-ap-node-bar',
      role: 'toolbar',
      'aria-label': '章节快捷操作',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      canPolish
        ? h('button', {
          type: 'button',
          className: 'sw-mini pri sw-ap-node-act',
          title: hasPartialSel
            ? 'AI 润色选中文字（' + String(selBar!.text.trim().length) + ' 字）'
            : 'AI 润色当前整节',
          onMouseDown: (e: { preventDefault(): void }) => {
            e.preventDefault()
            snapshotSelectionForNode(nodeId)
          },
          onTouchStart: () => {
            snapshotSelectionForNode(nodeId)
          },
          onPointerDown: (e: { preventDefault(): void }) => {
            snapshotSelectionForNode(nodeId)
            e.preventDefault()
          },
          onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
            e.stopPropagation()
            const liveSel = typeof window !== 'undefined' ? (window.getSelection()?.toString() ?? '').trim() : ''
            const resolved = resolvePolishTargetText(liveSel, lastSelectionRef.current, nodeId, fallbackText)
            if (resolved.text === '') {
              props.toast('当前章节暂无可润色正文')
              return
            }
            const btn = e.currentTarget as HTMLElement | null
            const r = btn?.getBoundingClientRect?.()
            const x = r != null ? Math.round(r.left) : (e.clientX ?? 120)
            const y = r != null ? Math.round(r.bottom + 6) : (e.clientY ?? 120)
            openPolishPanel(x, y, nodeId, resolved.text, resolved.isPartial)
          },
        }, '✨ AI 润色')
        : null,
      h('button', {
        type: 'button',
        className: 'sw-mini sw-ap-node-act',
        'aria-label': '章节更多操作',
        title: '章节更多操作（确认本节、分页/独立页、编辑本节、跳转节点）',
        onMouseDown: (e: { preventDefault(): void }) => {
          e.preventDefault()
          snapshotSelectionForNode(nodeId)
        },
        onTouchStart: () => {
          snapshotSelectionForNode(nodeId)
        },
        onPointerDown: (e: { preventDefault(): void }) => {
          snapshotSelectionForNode(nodeId)
          e.preventDefault()
        },
        onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
          e.stopPropagation()
          const btn = e.currentTarget as HTMLElement | null
          const r = btn?.getBoundingClientRect?.()
          const x = r != null ? Math.round(r.right) : (e.clientX ?? 120)
          const y = r != null ? Math.round(r.bottom + 4) : (e.clientY ?? 120)
          openContextMenuForNode(nodeId, x, y, fallbackText.trim(), undefined, 'portrait', { fromToolbarMore: true })
        },
      }, '更多选项'),
    )
  }

  const signNodeInPlace = async (nodeId: string): Promise<void> => {
    if (signingId !== '' || data == null) return
    const st = data.nodeStates[nodeId]
    if (st == null) return
    setSigningId(nodeId)
    try {
      const j = await apiPost<{ ok?: boolean; signed?: string[]; skipped?: Array<{ id: string; reason: string }>; error?: string }>(API + '/unit/sign', {
        dialog: props.dir,
        ids: [nodeId],
      })
      if (j.ok !== true) {
        props.toast('确认失败：' + String(j.error ?? '未知错误'))
        return
      }
      const signed = Array.isArray(j.signed) ? j.signed : []
      const skip = Array.isArray(j.skipped) ? j.skipped.find((x) => x.id === nodeId) : undefined
      if (signed.length === 0 && skip != null && skip.reason !== '已经签过') {
        props.toast('无法确认：' + skip.reason)
        return
      }
      setData((prev) => {
        if (prev == null) return prev
        const curSt = prev.nodeStates[nodeId]
        const wasUnconfirmed = curSt != null && (!curSt.confirmed || (curSt.reconfirm !== '' && curSt.reconfirm !== 'none'))
        const nextStates = curSt == null
          ? prev.nodeStates
          : { ...prev.nodeStates, [nodeId]: { ...curSt, confirmed: true, reconfirm: 'none' } }
        const nextToc = prev.tocItems.map((t) => (t.id === nodeId ? { ...t, confirmed: true, reconfirm: 'none' } : t))
        return {
          ...prev,
          nodeStates: nextStates,
          tocItems: nextToc,
          unconfirmedCount: wasUnconfirmed ? Math.max(0, prev.unconfirmedCount - 1) : prev.unconfirmedCount,
        }
      })
      props.toast('已确认：' + st.title)
      props.onRefresh()
    } catch (e) {
      props.toast('确认失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSigningId('')
    }
  }

  const copySelection = (text: string): void => {
    if (text === '') return
    if (typeof navigator !== 'undefined' && navigator.clipboard != null) {
      void navigator.clipboard.writeText(text).then(() => props.toast('已复制选中文字')).catch(() => {})
    }
  }

  const renderInlineNodeEditor = (
    nodeId: string,
    paraStyle?: Record<string, string | number>,
    landscape = false,
  ): unknown => {
    const d = drafts[nodeId]
    if (d == null || d.kind !== 'node') return null
    const isAct = activeDraftKey === nodeId
    return h('div', {
      key: 'inline-node-' + d.nodeId,
      'data-inline-node-id': d.nodeId,
      className: 'sw-ap-inline-node' + (isAct ? ' active' : ''),
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      onContextMenu: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      d.loading
        ? h('div', { className: 'sw-dim', style: { padding: '16px 0', textAlign: 'center' } }, '正在加载源文档…')
        : h(RenderedBlockEditor, {
          value: d.md,
          onChange: (nextMd) => updateDraftMd(nodeId, nextMd),
          dir: props.dir,
          rev: mediaRev,
          format: docFormat,
          chapterNum: d.headingNum,
          nodeId: d.nodeId,
          sectionTitle: (d.headingNum !== '' ? d.headingNum + ' ' : '') + d.title,
          flushRef: isAct ? activeEditorFlushRef : undefined,
          deactivateSeq: editorDeactivateSeq,
          toolbarPortalTarget: isAct ? ribbonSlotEl : null,
          toast: props.toast,
          focusQuery: isAct ? d.focusQuery : '',
          focusTableHint: isAct ? (d.focusTableHint ?? null) : null,
          focusSeq: isAct ? d.focusSeq : 0,
          scrollOnFocusQuery: false,
          bodyStyleOverride: paraStyle,
          landscape,
          paperVisual: {
            enabled: false,
            initialOrientation: landscape ? 'landscape' : 'portrait',
          },
          imgBusy: d.imgBusy,
          onActivate: () => { setViewMode('edit'); setActiveDraftKey(nodeId) },
          onSave: () => { requestSaveAllDrafts() },
          onEditTable: (table, range) => {
            setActiveDraftKey(nodeId)
            setDrafts((prev) => {
              const c = prev[nodeId]
              return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, tblEdit: { table, range } } } : prev
            })
          },
          onInsertTableAfter: (block) => {
            setActiveDraftKey(nodeId)
            setDrafts((prev) => {
              const c = prev[nodeId]
              return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, insertTableTarget: { block } } } : prev
            })
          },
          onUploadImage: (file, target) => handleInlineUploadImage(nodeId, file, target),
          onEditSvg: (rel) => setSvgEditTarget({ rel, nodeId }),
        }),
    )
  }

  const renderInlineBlockEditor = (
    target: ActiveEditBlockState,
    paraStyle?: Record<string, string | number>,
    landscape = false,
  ): unknown => {
    const d = drafts[target.nodeId]
    if (d == null || d.kind !== 'node') return null
    return h('div', {
      key: 'inline-blk-' + d.nodeId + '-' + String(target.blockIdx),
      'data-inline-node-id': d.nodeId,
      'data-inline-block-idx': String(target.blockIdx),
      className: 'sw-ap-inline-node sw-ap-inline-blk active',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      onContextMenu: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h(RenderedBlockEditor, {
        value: d.md,
        onChange: (nextMd) => updateDraftMd(target.nodeId, nextMd, true, true),
        dir: props.dir,
        rev: mediaRev,
        format: docFormat,
        chapterNum: d.headingNum,
        nodeId: d.nodeId,
        sectionTitle: (d.headingNum !== '' ? d.headingNum + ' ' : '') + d.title,
        flushRef: activeEditorFlushRef,
        deactivateSeq: editorDeactivateSeq,
        toolbarPortalTarget: ribbonSlotEl,
        toast: props.toast,
        onlyBlockIndex: target.blockIdx,
        focusCaretOffset: target.caretOffset,
        initialTableCell: target.tableCell,
        focusSeq: target.seq,
        scrollOnFocusQuery: false,
        bodyStyleOverride: paraStyle,
        landscape,
        paperVisual: {
          enabled: false,
          initialOrientation: landscape ? 'landscape' : 'portrait',
        },
        imgBusy: d.imgBusy,
        onActivate: () => { setViewMode('edit'); setActiveDraftKey(target.nodeId) },
        onActiveBlockIndexChange: (nextIdx) => {
          if (nextIdx == null) {
            exitActiveBlockEdit()
            return
          }
          activeEditorFlushRef.current?.()
          flushPendingDraftSync()
          const latest = draftsRef.current[target.nodeId]
          const latestMd = latest?.kind === 'node' ? latest.md : d.md
          frozenDraftRef.current = {
            nodeId: target.nodeId,
            blockIdx: nextIdx,
            md: latestMd,
            blockCount: parseEditableBlocks(latestMd).length,
          }
          const nextSeq = (openReqSeqRef.current += 1)
          setActiveEditBlock({
            nodeId: target.nodeId,
            blockIdx: nextIdx,
            caretOffset: null,
            tableCell: null,
            seq: nextSeq,
          })
        },
        onBlurOutside: () => { exitActiveBlockEdit() },
        onSave: () => { requestSaveAllDrafts() },
        onEditTable: (table, range) => {
          setActiveDraftKey(target.nodeId)
          setDrafts((prev) => {
            const c = prev[target.nodeId]
            return c?.kind === 'node' ? { ...prev, [target.nodeId]: { ...c, tblEdit: { table, range } } } : prev
          })
        },
        onInsertTableAfter: (block) => {
          setActiveDraftKey(target.nodeId)
          setDrafts((prev) => {
            const c = prev[target.nodeId]
            return c?.kind === 'node' ? { ...prev, [target.nodeId]: { ...c, insertTableTarget: { block } } } : prev
          })
        },
        onUploadImage: (file, upTarget) => handleInlineUploadImage(target.nodeId, file, upTarget),
        onEditSvg: (rel) => setSvgEditTarget({ rel, nodeId: target.nodeId }),
      }),
    )
  }

  const renderPageContent = (
    page: SimPage,
    spec: DocPreviewSpec,
    hostNodeSet: Set<string> = new Set(),
    activeFindHit: PreviewFindHit | null = null,
    hostSingleBlock: ActiveEditBlockState | null = null,
  ): unknown => {
    const { mTop, mBot, mLeft, mRight } = resolveBodyMargins(spec)
    const padStyle = { padding: `${mTop}px ${mRight}px ${mBot}px ${mLeft}px` }

    if (page.kind === 'cover') {
      const landscape = page.orientation === 'landscape'
      const paperWCm = landscape ? COVER_A4_H_CM : COVER_A4_W_CM
      const maxImgCm = landscape ? COVER_A4_LANDSCAPE_MAX_IMG_CM : COVER_A4_MAX_IMG_CM
      const bgImages = page.lines.filter((l) => l.kind === 'image' && l.role === 'background')
      const hdrImages = page.lines.filter((l) => l.kind === 'image' && l.role === 'header')
      const ftrImages = page.lines.filter((l) => l.kind === 'image' && l.role === 'footer')
      const bodyLines = page.lines.filter((l) => !(l.kind === 'image' && (l.role === 'background' || l.role === 'header' || l.role === 'footer')))

      return h('div', {
        className: 'sw-covpage' + (landscape ? ' landscape' : ''),
        'data-node-id': '__cover__',
      },
        ...bgImages.map((l, i) => (
          l.imageUrl != null && l.imageUrl !== ''
            ? h('img', {
              key: 'bg-' + String(i),
              src: l.imageUrl,
              alt: '封面背景',
              className: 'sw-covbg' + (l.width != null && l.width > 0 ? ' wm' : ''),
              style: l.width != null && l.width > 0 ? { width: String(Math.min(l.width, paperWCm)) + 'cm' } : undefined,
            })
            : null
        )),
        hdrImages.length === 0
          ? null
          : h('div', { className: 'sw-covhdr' },
            ...hdrImages.map((l, i) => {
              const imgW = typeof l.width === 'number' && Number.isFinite(l.width) && l.width > 0
                ? Math.min(l.width, paperWCm)
                : COVER_A4_DEFAULT_IMG_CM
              return h('div', {
                key: 'hdr-' + String(i),
                className: 'sw-covhdr-img',
                style: l.align != null ? { textAlign: l.align } : undefined,
              },
                l.imageUrl != null && l.imageUrl !== ''
                  ? h('img', { src: l.imageUrl, alt: '封面页眉图片', style: { width: String(imgW) + 'cm' } })
                  : h('span', { className: 'sw-dim' }, l.label ?? ('[页眉图] ' + String(l.image ?? ''))),
              )
            }),
          ),
        ftrImages.length === 0
          ? null
          : h('div', { className: 'sw-covftr' },
            ...ftrImages.map((l, i) => {
              const imgW = typeof l.width === 'number' && Number.isFinite(l.width) && l.width > 0
                ? Math.min(l.width, paperWCm)
                : COVER_A4_DEFAULT_IMG_CM
              return h('div', {
                key: 'ftr-' + String(i),
                className: 'sw-covftr-img',
                style: l.align != null ? { textAlign: l.align } : undefined,
              },
                l.imageUrl != null && l.imageUrl !== ''
                  ? h('img', { src: l.imageUrl, alt: '封面页脚图片', style: { width: String(imgW) + 'cm' } })
                  : h('span', { className: 'sw-dim' }, l.label ?? ('[页脚图] ' + String(l.image ?? ''))),
              )
            }),
          ),
        h('div', { className: 'sw-covbody' },
          ...bodyLines.map((l, i) => {
            if (l.kind === 'blank') {
              const blankSt = resolveCoverTextStyle(l, docFormat?.body)
              return h('div', {
                key: 'cb-' + String(i),
                className: 'sw-covblank',
                style: {
                  fontSize: String(blankSt.size) + 'pt',
                  lineHeight: coverWordLineHeight(blankSt.lineSpacing),
                  marginTop: String(blankSt.spaceBefore) + 'pt',
                  marginBottom: String(blankSt.spaceAfter) + 'pt',
                },
              }, '\u00a0')
            }
            if (l.kind === 'table') return renderCoverSimTable(l, i, undefined, landscape)
            if (l.kind === 'image') {
              const imgW = typeof l.width === 'number' && Number.isFinite(l.width) && l.width > 0
                ? Math.min(l.width, maxImgCm)
                : COVER_A4_DEFAULT_IMG_CM
              return h('div', {
                key: 'ci-' + String(i),
                className: 'sw-covimg',
                style: l.align != null ? { textAlign: l.align } : undefined,
              },
                l.imageUrl != null && l.imageUrl !== ''
                  ? h('img', { src: l.imageUrl, alt: '封面图片', style: { width: String(imgW) + 'cm' } })
                  : h('span', { className: 'sw-dim' }, l.label ?? ('[图片] ' + String(l.image ?? ''))),
              )
            }
            const st = resolveCoverTextStyle(l, docFormat?.body)
            const explicitIndent = typeof (l as { firstLineIndent?: number }).firstLineIndent === 'number'
              && Number.isFinite((l as { firstLineIndent?: number }).firstLineIndent)
              && ((l as { firstLineIndent?: number }).firstLineIndent as number) > 0
              ? ((l as { firstLineIndent?: number }).firstLineIndent as number)
              : 0
            return h('div', {
              key: 'cl-' + String(i),
              className: 'sw-covline',
              style: {
                fontFamily: cssFontFamily(st.font, st.westFont),
                fontSize: String(st.size) + 'pt',
                fontWeight: st.bold ? 700 : 400,
                ...(st.italic ? { fontStyle: 'italic' } : {}),
                ...(st.color != null ? { color: st.color } : {}),
                ...(explicitIndent > 0 ? { textIndent: String(explicitIndent) + 'em' } : {}),
                textAlign: st.align,
                lineHeight: coverWordLineHeight(st.lineSpacing),
                marginTop: String(st.spaceBefore) + 'pt',
                marginBottom: String(st.spaceAfter) + 'pt',
              },
            }, String(l.text ?? ''))
          }),
        ),
      )
    }

    const effHdrEnabled = docFormat != null
      ? docFormat.header?.enabled !== false
      : (spec.header != null && spec.header.text !== '')
    const effHdrRawText = docFormat?.header?.text ?? spec.header?.text ?? ''
    const effHdrText = resolvedHeaderText != null
      ? resolvedHeaderText
      : ((spec.header?.text != null && spec.header.text !== '' && (effHdrRawText === '' || effHdrRawText.includes('{{')))
        ? spec.header.text
        : effHdrRawText)
    const effHdrAlign = (docFormat?.header?.align ?? spec.header?.align ?? 'center') as 'left' | 'center' | 'right'
    const effHdrUnderline = docFormat?.header?.underline !== false
    const effHdrFontFamily = docFormat?.header?.font != null && docFormat.header.font !== ''
      ? cssFontFamily(docFormat.header.font, docFormat.header.westFont)
      : undefined
    const effHdrFontSize = docFormat?.header?.size != null ? String(docFormat.header.size) + 'pt' : undefined

    if (page.kind === 'toc') {
      const isFigOrTblToc = page.tocKind === 'lof' || page.tocKind === 'lot'
      const tocCfg = docFormat?.toc
      const tocLevels = tocCfg?.styles?.levels
      const tocHeadingStyle = tocCfg?.styles?.heading
      const tocFigTblStyle = tocCfg?.styles?.figureTable
      const tocPageNumStyle = tocCfg?.styles?.pageNumber
      const showTocPageNums = tocCfg?.showPageNumbers !== false
      const tocLeader = tocCfg?.tabLeader ?? 'dot'
      const tocLeaderBorder = tocLeader === 'hyphen'
        ? '1px dashed #94a3b8'
        : tocLeader === 'underscore'
          ? '1px solid #94a3b8'
          : tocLeader === 'none'
            ? 'none'
            : '1px dotted #94a3b8'
      const showTocHeader = docFormat?.header?.showOnToc === true && effHdrEnabled && effHdrText !== ''
      const tocOwnPgFmt = tocCfg?.pageNumber ?? 'lowerRoman'
      const tocOwnPgStart = tocCfg?.pageNumberStart ?? 1
      const tocOwnPgText = formatPageNumByFmt(tocOwnPgStart + (page.tocSecIdx ?? 0), tocOwnPgFmt)
      const tocFtrCfg = tocCfg?.footer
      const tocFtrAlign = (tocFtrCfg?.align ?? docFormat?.footer?.align ?? 'center') as 'left' | 'center' | 'right'
      const tocFtrFont = tocFtrCfg?.font ?? docFormat?.footer?.font
      const tocFtrWestFont = tocFtrCfg?.westFont ?? docFormat?.footer?.westFont
      const tocFtrSize = tocFtrCfg?.size ?? docFormat?.footer?.size

      return h('div', { className: 'sw-ap-page-in', style: padStyle },
        showTocHeader
          ? h('div', {
            className: 'sw-ap-hdr',
            style: {
              textAlign: effHdrAlign,
              borderBottom: effHdrUnderline ? '1px solid #cbd5e1' : 'none',
              ...(effHdrFontFamily != null ? { fontFamily: effHdrFontFamily } : {}),
              ...(effHdrFontSize != null ? { fontSize: effHdrFontSize } : {}),
            },
          }, effHdrText)
          : null,
        page.isFirst
          ? h('div', {
            className: 'sw-ap-toctitle',
            style: {
              ...(tocHeadingStyle?.font ? { fontFamily: cssFontFamily(tocHeadingStyle.font, tocHeadingStyle.westFont) } : {}),
              ...(tocHeadingStyle?.size != null ? { fontSize: String(tocHeadingStyle.size) + 'pt' } : {}),
              ...(tocHeadingStyle?.bold != null ? { fontWeight: tocHeadingStyle.bold ? 700 : 400 } : {}),
              ...(tocHeadingStyle?.align != null ? { textAlign: tocHeadingStyle.align === 'both' ? 'justify' : tocHeadingStyle.align } : {}),
              ...(tocHeadingStyle?.lineSpacing != null ? { lineHeight: String(tocHeadingStyle.lineSpacing) } : {}),
            },
          }, page.title)
          : null,
        h('div', { className: 'sw-ap-toclist' },
          page.entries.map((ent, idx) => {
            const levelStyle = !isFigOrTblToc && Array.isArray(tocLevels)
              ? (tocLevels.find((lv, li) => (lv.level ?? li + 1) === ent.level) ?? tocLevels[ent.level - 1])
              : undefined
            const rowCfg = isFigOrTblToc ? tocFigTblStyle : levelStyle
            const isBold = isFigOrTblToc
              ? (tocFigTblStyle?.bold === true)
              : (levelStyle?.bold != null ? levelStyle.bold === true : ent.level === 1)
            const rowClass = isFigOrTblToc
              ? 'sw-ap-tocrow sw-ap-tocrow-sub'
              : 'sw-ap-tocrow lv' + String(Math.min(4, ent.level))
            const leftPad = rowCfg?.leftIndentCm != null
              ? String(Math.round(rowCfg.leftIndentCm * 37.795)) + 'px'
              : (isFigOrTblToc ? '0px' : String((ent.level - 1) * 18) + 'px')
            return h('div', {
              key: 'te-' + ent.id + '-' + String(idx),
              className: rowClass,
              style: {
                paddingLeft: leftPad,
                fontWeight: isBold ? 700 : 400,
                ...(rowCfg?.font ? { fontFamily: cssFontFamily(rowCfg.font, rowCfg.westFont) } : {}),
                ...(rowCfg?.size != null ? { fontSize: String(rowCfg.size) + 'pt' } : {}),
                ...(rowCfg?.lineSpacing != null ? { lineHeight: String(rowCfg.lineSpacing) } : {}),
              },
              title: ent.targetPage != null ? '点击跳转到第 ' + String(ent.pageNum) + ' 页' : '点击跳转到该章节',
              onClick: () => {
                if (ent.targetPage != null) jumpToPage(ent.targetPage)
                else jumpToNode(ent.id)
              },
            },
              h('span', { className: 'sw-ap-toctxt' }, (() => {
                if (isFigOrTblToc) return ent.title
                const p = headingPrefixFor(docFormat, ent.level, ent.headingNum)
                return p !== '' ? p + stripLeadingHeadingNumber(ent.title) : ent.title
              })()),
              showTocPageNums
                ? h('span', { className: 'sw-ap-tocdots', style: { borderBottom: tocLeaderBorder } })
                : null,
              showTocPageNums
                ? h('span', {
                  className: 'sw-ap-tocpg',
                  style: {
                    ...(tocPageNumStyle?.font ? { fontFamily: cssFontFamily(tocPageNumStyle.font, tocPageNumStyle.westFont) } : {}),
                    ...(tocPageNumStyle?.size != null ? { fontSize: String(tocPageNumStyle.size) + 'pt' } : {}),
                    ...(tocPageNumStyle?.bold != null ? { fontWeight: tocPageNumStyle.bold ? 700 : 400 } : {}),
                  },
                }, String(ent.pageNum))
                : null,
            )
          }),
        ),
        tocOwnPgText !== ''
          ? h('div', {
            className: 'sw-ap-ftr',
            style: {
              textAlign: tocFtrAlign,
              ...(tocFtrFont ? { fontFamily: cssFontFamily(tocFtrFont, tocFtrWestFont) } : {}),
              ...(tocFtrSize != null ? { fontSize: String(tocFtrSize) + 'pt' } : {}),
            },
          }, tocOwnPgText)
          : null,
      )
    }

    // Body page
    const headingMap = new Map<number, DocHeadingStyle>()
    for (const hs of spec.styles.heading) headingMap.set(hs.level, hs)
    const effectiveBody = effectiveBodyStyleOf(spec.styles.body, docFormat)
    const bodyFont = cssFontFamily(effectiveBody.font, effectiveBody.westFont)
    const bodyMetrics = resolveBodyLineMetrics(effectiveBody)
    const tblFont = cssFontFamily(spec.styles.tableText?.font, spec.styles.body.westFont)
    const tblSizePt = spec.styles.tableText?.size ?? 10
    const threeLine = spec.table?.threeLine === true && spec.isTemplateShell !== true
    const tblStyle = { fontFamily: tblFont, fontSize: String(tblSizePt) + 'pt' }

    const renderBodyItem = (it: BodyRenderItem, idx: number): unknown => {
      const k = 'b-' + String(page.pageNum) + '-' + String(idx)
      const nid = it.sourceNodeId
      const activeQ = findOpen ? findQuery : ''
      const isActiveHitBlock = activeFindHit != null && activeFindHit.pageNum === page.pageNum && activeFindHit.blockIdx === idx
      if (it.kind === 'heading') {
        const hs = headingMap.get(it.level)
        const st = nid != null ? data?.nodeStates[nid] : undefined
        const showUnconfirmed = it.isNodeHeading === true && st != null && st.kind !== 'module'
          && (!st.confirmed || (st.reconfirm !== '' && st.reconfirm !== 'none'))
        const targetKey = it.anchorId ?? (it.isNodeHeading === true ? nid : undefined)
        const isHl = targetKey != null && targetKey === hlNodeId
        const p = headingPrefixFor(docFormat, it.level, it.headingNum)
        const txt = p !== '' ? stripLeadingHeadingNumber(it.text) : it.text
        const canEditTitle = viewMode === 'edit' && it.isNodeHeading === true && nid != null && nid !== ''
        const isEditingThisTitle = canEditTitle && editingTitle != null && editingTitle.nodeId === nid
        const hAlign = it.align ?? hs?.align ?? (it.level === 1 ? 'center' : 'left')
        const commitTitle = async (cur: { nodeId: string; origTitle: string; draft: string; saving: boolean }): Promise<void> => {
          if (cur.saving || titleCommitRef.current) return
          const nextTitle = cur.draft.trim()
          if (nextTitle === '' || nextTitle === cur.origTitle.trim()) {
            setEditingTitle(null)
            return
          }
          titleCommitRef.current = true
          setEditingTitle((prev) => (prev != null && prev.nodeId === cur.nodeId ? { ...prev, saving: true } : prev))
          try {
            const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/edit', {
              dialog: props.dir,
              id: cur.nodeId,
              fields: { title: nextTitle },
              syncMergedParent: true,
            })
            if (j.ok !== true) {
              props.toast('修改标题失败：' + String(j.error ?? '未知错误'))
              setEditingTitle(null)
              return
            }
            setEditingTitle(null)
            await loadPreview(true)
            props.onRefresh?.()
            props.toast('已更新标题')
          } catch (e) {
            props.toast('修改标题失败：' + (e instanceof Error ? e.message : String(e)))
            setEditingTitle(null)
          } finally {
            titleCommitRef.current = false
          }
        }
        return h('div', {
          key: k,
          className: 'sw-ap-h sw-ap-h' + String(Math.min(6, it.level)) + (isHl ? ' hl' : '') + (canEditTitle && !isEditingThisTitle ? ' sw-ap-h-editable' : '') + (isEditingThisTitle ? ' sw-ap-h-editing' : ''),
          'data-node-id': nid,
          'data-block-idx': it.isNodeHeading !== true && it.sourceBlockIdx != null ? String(it.sourceBlockIdx) : undefined,
          title: canEditTitle && !isEditingThisTitle ? '点击原地修改标题名称' : undefined,
          onClick: canEditTitle && !isEditingThisTitle
            ? (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              activeEditorFlushRef.current?.()
              if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
                document.activeElement.blur()
              }
              setEditorDeactivateSeq((n) => n + 1)
              frozenDraftRef.current = null
              if (activeEditBlock != null) setActiveEditBlock(null)
              if (activeDraftKey !== '') setActiveDraftKey('')
              titleCommitRef.current = false
              setEditingTitle({ nodeId: nid, origTitle: txt, draft: txt, saving: false })
              if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => { titleInputRef.current?.focus(); titleInputRef.current?.select() })
              }
            }
            : (isEditingThisTitle ? (e: { stopPropagation(): void }) => e.stopPropagation() : undefined),
          onDoubleClick: canEditTitle ? (e: { stopPropagation(): void }) => e.stopPropagation() : undefined,
          style: {
            fontFamily: it.font != null && it.font !== '' ? cssFontFamily(it.font, hs?.westFont) : cssFontFamily(hs?.font, hs?.westFont),
            fontSize: String(it.size ?? hs?.size ?? 12) + 'pt',
            textAlign: hAlign,
            fontWeight: hs?.bold === false ? 400 : 700,
            ...(it.lineSpacing != null ? { lineHeight: String(it.lineSpacing) } : {}),
            ...(it.color != null ? { color: it.color } : {}),
            marginTop: String(hs?.before ?? 8) + 'pt',
            marginBottom: String(hs?.after ?? 4) + 'pt',
          },
        },
          p !== '' ? h('span', { key: 'hp', className: 'sw-ap-h-num' }, p) : null,
          isEditingThisTitle
            ? h('input', {
              key: 'ht-in',
              ref: titleInputRef,
              type: 'text',
              className: 'sw-ap-h-input',
              value: editingTitle.draft,
              disabled: editingTitle.saving,
              'aria-label': '修改标题名称',
              style: { textAlign: hAlign },
              onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
              onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
              onInput: (e: { target: { value: string } }) => {
                const v = e.target.value
                setEditingTitle((prev) => (prev != null && prev.nodeId === nid ? { ...prev, draft: v } : prev))
              },
              onBlur: () => { void commitTitle(editingTitle) },
              onKeyDown: (e: KeyboardEvent) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  void commitTitle(editingTitle)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  if (!editingTitle.saving) setEditingTitle(null)
                }
              },
            })
            : h('span', { key: 'ht' }, (() => {
              const renderSeg = (t: string): unknown => (activeQ !== ''
                ? renderRichWithFindMarks(t, activeQ, findCase, isActiveHitBlock ? activeFindHit.occInBlock : null, k + '-ht')
                : renderInlineRich(t))
              return polishPanel != null && nid === polishPanel.nodeId
                ? renderRichWithPolishLock(txt, polishPanel.selectedText, polishBusy, k + '-hpl', renderSeg)
                : renderSeg(txt)
            })()),
          showUnconfirmed ? h('span', { className: 'sw-ap-unconf' }, '未确认') : null,
          viewMode !== 'edit' && it.isNodeHeading === true && nid != null && (openCommentsByNode.get(nid)?.length ?? 0) > 0
            ? h('button', {
              type: 'button',
              className: 'sw-ap-cmt-chip',
              title: '查看本节 ' + String(openCommentsByNode.get(nid)?.length ?? 0) + ' 条未处理批注',
              onClick: (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                focusCommentsForNode(nid)
              },
            }, '批注 ' + String(openCommentsByNode.get(nid)?.length ?? 0))
            : null,
          !isEditingThisTitle && activeStaticNodeId === nid && nid !== '' && activeDraftKey !== nid
            ? renderPreviewNodeBar(nid, txt)
            : null,
        )
      }
      if (it.kind === 'emptyHint') {
        return h('div', { key: k, className: 'sw-ap-emptysec', 'data-node-id': nid, 'data-block-idx': '0' }, '（本节暂无正文）')
      }
      if (it.kind === 'para') {
        const nodeOpenCmts = viewMode !== 'edit' && nid != null ? (openCommentsByNode.get(nid) ?? []) : []
        const renderParaText = (t: string): unknown => {
          if (activeQ !== '') {
            return renderRichWithFindMarks(t, activeQ, findCase, isActiveHitBlock ? activeFindHit.occInBlock : null, k + '-p')
          }
          if (viewMode !== 'edit' && nid != null && nodeOpenCmts.length > 0) {
            return renderRichWithCommentAnchors(t, nid, nodeOpenCmts, pulseCommentKey, k + '-ca', focusCommentsForNode)
          }
          return renderInlineRich(t)
        }
        return h('div', {
          key: k,
          className: 'sw-ap-p',
          'data-node-id': nid,
          'data-block-idx': it.sourceBlockIdx != null ? String(it.sourceBlockIdx) : undefined,
          'data-para-offset': it.paraCharOffset != null && it.paraCharOffset > 0 ? String(it.paraCharOffset) : undefined,
          style: {
            fontFamily: it.font != null && it.font !== '' ? cssFontFamily(it.font, spec.styles.body.westFont) : bodyFont,
            fontSize: String(it.size ?? bodyMetrics.fontSizePt) + 'pt',
            lineHeight: it.lineSpacing != null ? String(it.lineSpacing) : bodyMetrics.lineHeightCss,
            ...(it.color != null ? { color: it.color } : {}),
            marginTop: it.continued === true ? '0' : String(bodyMetrics.beforePt) + 'pt',
            marginBottom: it.splitBottom === true ? '0' : String(bodyMetrics.afterPt) + 'pt',
            textIndent: it.continued === true
              ? '0'
              : (it.firstLineIndent != null
                ? (it.firstLineIndent > 0 ? String(it.firstLineIndent) + 'em' : '0')
                : (bodyMetrics.firstIndentChars > 0 ? String(bodyMetrics.firstIndentChars) + 'em' : '0')),
            textAlign: it.align ?? effectiveBody.align ?? 'justify',
          },
        }, polishPanel != null && nid === polishPanel.nodeId
          ? renderRichWithPolishLock(
            it.text,
            polishPanel.selectedText,
            polishBusy,
            k + '-ppl',
            renderParaText,
          )
          : (activeQ !== ''
            ? renderRichWithFindMarks(it.text, activeQ, findCase, isActiveHitBlock ? activeFindHit.occInBlock : null, k + '-p')
            : (viewMode !== 'edit' && nid != null && nodeOpenCmts.length > 0
              ? renderRichWithCommentAnchors(it.text, nid, nodeOpenCmts, pulseCommentKey, k + '-ca', focusCommentsForNode)
              : renderInlineRich(it.text))))
      }
      if (it.kind === 'image') {
        const canEditSvgNow = viewMode === 'edit' && /\.svg$/i.test(it.path)
        const isStandalone = page.standaloneImage === true
        const imgFmt = !isStandalone
          ? resolveFormatImageStyle(docFormat?.image, { landscape: page.orientation === 'landscape' })
          : null
        const figCapAlign = docFormat?.figureCaption?.align === 'justify' ? 'center' : (docFormat?.figureCaption?.align ?? 'center')
        const svgHitCount = activeQ !== '' && it.svgText != null && it.svgText !== ''
          ? countLiteralOccurrences(it.svgText, activeQ, findCase)
          : 0
        const isActiveSvgHit = isActiveHitBlock && activeFindHit?.isSvgText === true
        return h('figure', {
          key: k,
          className: 'sw-ap-fig' + (canEditSvgNow ? ' sw-ap-fig-editable' : ''),
          'data-node-id': nid,
          'data-block-idx': it.sourceBlockIdx != null ? String(it.sourceBlockIdx) : undefined,
          style: isStandalone
            ? {
              margin: 0,
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
            }
            : { textAlign: imgFmt?.align ?? 'center' },
        },
          canEditSvgNow
            ? h('button', {
              type: 'button',
              className: 'sw-ap-svgedit-btn',
              title: '编辑 SVG',
              onClick: (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                setSvgEditTarget({ rel: it.path, nodeId: nid !== '' ? nid : undefined })
              },
              onDoubleClick: (e: { stopPropagation(): void }) => {
                e.stopPropagation()
              },
            }, '编辑 SVG')
            : null,
          h('img', {
            className: 'sw-ap-img',
            src: contentMediaUrl(props.dir, it.path, mediaRev),
            alt: it.caption ?? '',
            loading: 'lazy',
            title: canEditSvgNow ? '双击编辑 SVG' : undefined,
            style: isStandalone
              ? {
                width: '100%',
                maxWidth: '100%',
                height: 'auto',
                maxHeight: 'calc(100% - 34px)',
                objectFit: 'contain',
                ...(canEditSvgNow ? { cursor: 'pointer' } : {}),
              }
              : {
                ...(imgFmt?.imgStyle ?? {}),
                ...(canEditSvgNow ? { cursor: 'pointer' } : {}),
              },
            onClick: canEditSvgNow
              ? (e: { stopPropagation(): void }) => { e.stopPropagation() }
              : undefined,
            onDoubleClick: canEditSvgNow
              ? (e: { stopPropagation(): void }) => { e.stopPropagation(); setSvgEditTarget({ rel: it.path, nodeId: nid !== '' ? nid : undefined }) }
              : undefined,
          }),
          svgHitCount > 0
            ? h('div', {
              className: 'sw-ap-svghit' + (isActiveSvgHit ? ' cur sw-ap-mark' : ''),
              title: canEditSvgNow ? '双击编辑 SVG' : '切到编辑模式后双击图片可编辑 SVG',
              style: canEditSvgNow ? { cursor: 'pointer' } : undefined,
              onClick: canEditSvgNow
                ? (e: { stopPropagation(): void }) => { e.stopPropagation() }
                : undefined,
              onDoubleClick: canEditSvgNow
                ? (e: { stopPropagation(): void }) => { e.stopPropagation(); setSvgEditTarget({ rel: it.path, nodeId: nid !== '' ? nid : undefined }) }
                : undefined,
            }, '图内命中 ' + String(svgHitCount) + ' 处（双击编辑 SVG）')
            : null,
          it.captionLabel != null
            ? h('figcaption', {
              className: 'sw-ap-cap',
              'data-block-idx': it.captionSourceBlockIdx != null ? String(it.captionSourceBlockIdx) : undefined,
              style: { textAlign: figCapAlign },
            }, activeQ !== ''
              ? renderRichWithFindMarks(it.captionLabel, activeQ, findCase, isActiveHitBlock && activeFindHit?.isSvgText !== true ? activeFindHit.occInBlock : null, k + '-fc')
              : it.captionLabel)
            : null,
        )
      }
      if (it.kind === 'table') {
        const tblFindHl = activeQ !== ''
          ? {
            query: activeQ,
            caseSensitive: findCase,
            activeCellKey: isActiveHitBlock ? (activeFindHit.cellKey ?? null) : null,
            activeOcc: isActiveHitBlock ? activeFindHit.occInBlock : null,
          }
          : null
        return h('div', {
          key: k,
          className: 'sw-ap-tblbox',
          'data-node-id': nid,
          'data-block-idx': it.sourceBlockIdx != null ? String(it.sourceBlockIdx) : undefined,
          'data-tbl-row-offset': it.sliceRowOffset != null && it.sliceRowOffset > 0 ? String(it.sliceRowOffset) : undefined,
        },
          it.captionLabel != null
            ? h('div', {
              className: 'sw-ap-cap',
              'data-block-idx': it.captionSourceBlockIdx != null ? String(it.captionSourceBlockIdx) : undefined,
            }, activeQ !== ''
              ? renderRichWithFindMarks(it.captionLabel, activeQ, findCase, isActiveHitBlock && activeFindHit.cellKey === 'cap' ? activeFindHit.occInBlock : null, k + '-tc')
              : it.captionLabel)
            : null,
          // 套壳母版项目：预览保持原有「标准网格表」口径（母版自带表样式，不套格式预设）
          renderSimTable(
            it.rows,
            it.cells,
            it.colAligns,
            false,
            k,
            threeLine,
            tblStyle,
            it.colWidthPcts,
            spec.isTemplateShell === true ? null : (docFormat?.table ?? null),
            it.rowHeights,
            tblFindHl,
            computeTableWidthPct(it.colWidths, page.orientation === 'landscape' ? 24.0 : 14.6),
          ),
        )
      }
      return null
    }

    const inlineParaStyle: Record<string, string | number> = {
      fontFamily: bodyFont,
      fontSize: String(bodyMetrics.fontSizePt) + 'pt',
      lineHeight: bodyMetrics.lineHeightCss,
      marginTop: String(bodyMetrics.beforePt) + 'pt',
      marginBottom: String(bodyMetrics.afterPt) + 'pt',
      textIndent: bodyMetrics.firstIndentChars > 0 ? String(bodyMetrics.firstIndentChars) + 'em' : '0',
      textAlign: effectiveBody.align ?? 'justify',
    }

    const renderReviewMarkupNode = (nid: string): unknown => {
      const d = drafts[nid]
      if (d == null || d.kind !== 'node') return null
      const diffRes = compareTexts(d.origMd, d.md)
      return h('div', {
        key: 'rev-node-' + nid,
        className: 'sw-ap-rev-node',
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        h('div', { className: 'sw-ap-rev-node-hd' },
          h('strong', null, '审阅修订 · ' + (d.headingNum !== '' ? d.headingNum + ' ' : '') + d.title),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => { setViewMode('edit'); setActiveDraftKey(nid) },
          }, '继续编辑'),
          h('button', {
            type: 'button',
            className: 'sw-mini pri',
            title: selBar != null && selBar.nodeId === nid && selBar.text.trim() !== '' && selBar.text.trim() !== d.md.trim()
              ? 'AI 润色选中文字（' + String(selBar.text.trim().length) + ' 字）'
              : 'AI 润色当前整节',
            onMouseDown: (e: { preventDefault(): void }) => {
              e.preventDefault()
              snapshotSelectionForNode(nid)
            },
            onTouchStart: () => {
              snapshotSelectionForNode(nid)
            },
            onPointerDown: (e: { preventDefault(): void }) => {
              snapshotSelectionForNode(nid)
              e.preventDefault()
            },
            onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
              e.stopPropagation()
              const liveSel = typeof window !== 'undefined' ? (window.getSelection()?.toString() ?? '').trim() : ''
              const resolved = resolvePolishTargetText(liveSel, lastSelectionRef.current, nid, d.md)
              if (resolved.text === '') return
              const btn = e.currentTarget as HTMLElement | null
              const r = btn?.getBoundingClientRect?.()
              openPolishPanel(r != null ? Math.round(r.left) : (e.clientX ?? 120), r != null ? Math.round(r.bottom + 6) : (e.clientY ?? 120), nid, resolved.text, resolved.isPartial)
            },
          }, '✨ AI 润色'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            'aria-label': '章节更多操作',
            title: '章节更多操作（确认本节、分页/独立页、编辑本节、跳转节点）',
            onMouseDown: (e: { preventDefault(): void }) => {
              e.preventDefault()
              snapshotSelectionForNode(nid)
            },
            onTouchStart: () => {
              snapshotSelectionForNode(nid)
            },
            onPointerDown: (e: { preventDefault(): void }) => {
              snapshotSelectionForNode(nid)
              e.preventDefault()
            },
            onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
              e.stopPropagation()
              const btn = e.currentTarget as HTMLElement | null
              const r = btn?.getBoundingClientRect?.()
              openContextMenuForNode(nid, r != null ? Math.round(r.right) : (e.clientX ?? 120), r != null ? Math.round(r.bottom + 4) : (e.clientY ?? 120), d.md.trim(), undefined, 'portrait', { fromToolbarMore: true })
            },
          }, '更多选项'),
          h('button', {
            type: 'button',
            className: 'sw-mini pri',
            title: '将当前修改确认为本节新基线',
            onClick: () => {
              const cur = draftsRef.current[nid]
              if (cur?.kind !== 'node') return
              const accepted = { ...cur, origMd: cur.md }
              draftsRef.current = { ...draftsRef.current, [nid]: accepted }
              setDrafts((prev) => ({ ...prev, [nid]: accepted }))
              props.toast('已接受本节全部修改')
            },
          }, '接受本节全部修改'),
          h('button', {
            type: 'button',
            className: 'sw-mini danger',
            title: '撤销本节所有未保存改动，恢复至基线',
            onClick: () => {
              const cur = draftsRef.current[nid]
              if (cur?.kind !== 'node') return
              const reverted = { ...cur, md: cur.origMd }
              draftsRef.current = { ...draftsRef.current, [nid]: reverted }
              setDrafts((prev) => ({ ...prev, [nid]: reverted }))
              props.toast('已撤销本节修改')
            },
          }, '撤销本节修改'),
        ),
        ...diffRes.blocks.map((blk, bi) => {
          if (blk.kind === 'same') {
            return h('div', { key: 'rb-s-' + String(bi), className: 'sw-ap-p', style: inlineParaStyle }, blk.left.join('\n'))
          }
          if (blk.kind === 'del') {
            return h('div', { key: 'rb-d-' + String(bi), className: 'sw-ap-p', style: inlineParaStyle },
              h('del', { className: 'sw-ap-rev-del' }, blk.left.join('\n')),
            )
          }
          if (blk.kind === 'ins') {
            return h('div', { key: 'rb-i-' + String(bi), className: 'sw-ap-p', style: inlineParaStyle },
              h('ins', { className: 'sw-ap-rev-ins' }, blk.right.join('\n')),
            )
          }
          const lText = blk.left.join('\n')
          const rText = blk.right.join('\n')
          const segs = diffSegments(lText, rText)
          const fmtOnly = lText.replace(/<!--\s*fmt:[^>]*-->/g, '') === rText.replace(/<!--\s*fmt:[^>]*-->/g, '')
          return h('div', { key: 'rb-r-' + String(bi), className: 'sw-ap-p', style: inlineParaStyle },
            fmtOnly
              ? h('span', { className: 'sw-ap-rev-fmt', title: '格式变更' }, rText.replace(/<!--\s*fmt:[^>]*-->/g, ''))
              : segs.map((seg, si) => (
                seg.kind === 'del'
                  ? h('del', { key: 'd-' + String(si), className: 'sw-ap-rev-del' }, seg.text)
                  : seg.kind === 'ins'
                    ? h('ins', { key: 'i-' + String(si), className: 'sw-ap-rev-ins' }, seg.text)
                    : h('span', { key: 's-' + String(si) }, seg.text)
              )),
          )
        }),
      )
    }

    const bodyChildren: unknown[] = []
    const insertedNodeIds = new Set<string>()
    let insertedSingleBlock = false
    for (let idx = 0; idx < page.items.length; idx += 1) {
      const it = page.items[idx]
      const nid = it.sourceNodeId ?? ''
      if (
        hostSingleBlock != null
        && nid === hostSingleBlock.nodeId
        && (
          (it.kind !== 'emptyHint' && it.sourceBlockIdx === hostSingleBlock.blockIdx)
          || (it.kind === 'emptyHint' && hostSingleBlock.blockIdx === 0)
        )
      ) {
        if (!insertedSingleBlock) {
          insertedSingleBlock = true
          bodyChildren.push(renderInlineBlockEditor(hostSingleBlock, inlineParaStyle, page.orientation === 'landscape'))
        }
        continue
      }
      if (nid !== '' && hostNodeSet.has(nid)) {
        if (!insertedNodeIds.has(nid)) {
          insertedNodeIds.add(nid)
          if (it.kind === 'heading' && it.isNodeHeading === true) {
            bodyChildren.push(renderBodyItem(it, idx))
          }
          const draftItem = drafts[nid]
          const showMarkup = reviewMode && reviewDisplay === 'markup' && activeDraftKey !== nid && draftItem?.kind === 'node' && draftItem.md !== draftItem.origMd
          bodyChildren.push(showMarkup
            ? renderReviewMarkupNode(nid)
            : renderInlineNodeEditor(nid, inlineParaStyle, page.orientation === 'landscape'))
        }
        continue
      }
      bodyChildren.push(renderBodyItem(it, idx))
    }

    const effFtrText = docFormat?.footer?.text ?? spec.footer.text ?? ''
    const effFtrPageNum = docFormat?.footer?.pageNumber ?? spec.footer.pageNumber
    const effFtrAlign = (docFormat?.footer?.align ?? 'center') as 'left' | 'center' | 'right'
    const effFtrFontFamily = docFormat?.footer?.font != null && docFormat.footer.font !== ''
      ? cssFontFamily(docFormat.footer.font, docFormat.footer.westFont)
      : undefined
    const effFtrFontSize = docFormat?.footer?.size != null ? String(docFormat.footer.size) + 'pt' : undefined

    const insertTokenIntoInlineHeader = (token: string): void => {
      const el = inlineHdrInputRef.current
      setInlineHeaderEdit((prev) => {
        if (prev == null) return null
        if (el != null && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
          const s = el.selectionStart
          const e = el.selectionEnd
          const next = prev.text.slice(0, s) + token + prev.text.slice(e)
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              el.focus({ preventScroll: true })
              el.setSelectionRange(s + token.length, s + token.length)
            })
          }
          return { ...prev, text: next }
        }
        return { ...prev, text: prev.text + token }
      })
    }

    return h('div', { className: 'sw-ap-page-in', style: padStyle },
      effHdrEnabled && (effHdrText !== '' || viewMode === 'edit')
        ? (viewMode === 'edit' && inlineHeaderEdit != null && inlineHeaderEdit.pageNum === page.pageNum
          ? h('div', {
            className: 'sw-ap-hdr',
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              overflow: 'visible',
              borderBottom: effHdrUnderline ? '1px solid #cbd5e1' : 'none',
            },
            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
            onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
          },
            h('input', {
              ref: inlineHdrInputRef,
              type: 'text',
              disabled: hfSaving,
              value: inlineHeaderEdit.text,
              placeholder: '输入页眉文字（留空默认用项目名，支持 {{project.name}}）',
              style: {
                flex: 1,
                minWidth: 0,
                border: '1px solid #60a5fa',
                borderRadius: '4px',
                padding: '1px 6px',
                font: 'inherit',
                fontSize: '10pt',
                textAlign: effHdrAlign,
                background: '#fff',
                color: '#111827',
                outline: 'none',
              },
              onInput: (e: { target: { value: string } }) => setInlineHeaderEdit((prev) => (prev != null ? { ...prev, text: e.target.value } : null)),
              onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  saveInlineHeaderText(inlineHeaderEdit.text)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setInlineHeaderEdit(null)
                }
              },
            }),
            h(HeaderFieldInsertMenu, {
              disabled: hfSaving,
              formFields: headerFormFields,
              onInsert: insertTokenIntoInlineHeader,
            }),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: hfSaving,
              title: hasHeaderOverride ? '清除本项目独立页眉覆盖，恢复跟随当前格式配置' : '当前已跟随格式配置（点击重新同步）',
              onClick: () => resetInlineHeaderToFormat(),
            }, '恢复跟随格式'),
            h('button', {
              type: 'button',
              className: 'sw-mini pri',
              disabled: hfSaving,
              onClick: () => saveInlineHeaderText(inlineHeaderEdit.text),
            }, hfSaving ? '保存中…' : '确认'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: hfSaving,
              onClick: () => setInlineHeaderEdit(null),
            }, '取消'),
          )
          : h('div', {
            className: 'sw-ap-hdr' + (viewMode === 'edit' ? ' sw-ap-hf-editable' : ''),
            style: {
              textAlign: effHdrAlign,
              borderBottom: effHdrUnderline ? '1px solid #cbd5e1' : 'none',
              color: effHdrText !== '' ? '#4b5563' : '#94a3b8',
              ...(effHdrFontFamily != null ? { fontFamily: effHdrFontFamily } : {}),
              ...(effHdrFontSize != null ? { fontSize: effHdrFontSize } : {}),
            },
            title: viewMode === 'edit' ? '点击就地修改页眉文字（样式/开关请在样式管理中配置）' : undefined,
            onClick: viewMode === 'edit'
              ? (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                setHfEdit(null)
                ensureHeaderFormFields()
                setInlineHeaderEdit({ pageNum: page.pageNum, text: effHdrRawText })
                if (typeof requestAnimationFrame === 'function') {
                  requestAnimationFrame(() => inlineHdrInputRef.current?.focus({ preventScroll: true }))
                }
              }
              : undefined,
          }, effHdrText !== '' ? effHdrText : '点击输入页眉文字…'))
        : null,
      h('div', { className: 'sw-ap-body' }, bodyChildren),
      effFtrPageNum || effFtrText !== '' || viewMode === 'edit'
        ? h('div', {
          className: 'sw-ap-ftr' + (viewMode === 'edit' ? ' sw-ap-hf-editable' : ''),
          style: {
            textAlign: effFtrAlign,
            ...(effFtrFontFamily != null ? { fontFamily: effFtrFontFamily } : {}),
            ...(effFtrFontSize != null ? { fontSize: effFtrFontSize } : {}),
          },
          title: viewMode === 'edit' ? '点击就地编辑页脚与页码（写入本项目 _源/格式.json）' : undefined,
          onClick: viewMode === 'edit'
            ? (e: { stopPropagation(): void; clientX: number; clientY: number }) => {
              e.stopPropagation()
              setHfEdit({
                kind: 'footer',
                x: e.clientX,
                y: e.clientY,
                text: effFtrText,
                pageNumber: effFtrPageNum,
                align: effFtrAlign,
              })
            }
            : undefined,
        },
          effFtrText !== '' ? h('span', null, effFtrText + '  ') : null,
          effFtrPageNum ? h('span', null, String(page.bodyPageNum)) : null,
          !effFtrPageNum && effFtrText === '' ? h('span', { style: { color: '#94a3b8' } }, '点击编辑页脚…') : null,
        )
        : null,
    )
  }

  const ctxNode = ctxMenu != null && data != null && ctxMenu.nodeId !== '__cover__'
    ? data.nodeStates[ctxMenu.nodeId] ?? null
    : null
  const ctxCanConfirm = ctxNode != null && ctxNode.kind !== 'module'
    && ctxNode.status !== 'doing' && ctxNode.status !== 'canceled'
    && (!ctxNode.confirmed || (ctxNode.reconfirm !== '' && ctxNode.reconfirm !== 'none'))

  const warnCount = data?.warnings.length ?? 0
  const unconfCount = data?.unconfirmedCount ?? 0
  const firstCoverPage = pages.find((p) => p.kind === 'cover')?.pageNum ?? null
  const firstCoverIdx = pages.findIndex((p) => p.kind === 'cover')
  const firstTocPage = pages.find((p) => p.kind === 'toc' && (p.tocKind == null || p.tocKind === 'main'))?.pageNum ?? null
  const firstLofPage = pages.find((p) => p.kind === 'toc' && p.tocKind === 'lof')?.pageNum ?? null
  const firstLotPage = pages.find((p) => p.kind === 'toc' && p.tocKind === 'lot')?.pageNum ?? null
  const coverDraft = drafts.__cover__?.kind === 'cover' ? drafts.__cover__ : null
  const mountCoverEditor = coverDraft != null && (activeDraftKey === '__cover__' || (!coverDraft.loading && coverDraft.md !== coverDraft.origMd))
  const mountedNodeIds = new Set<string>()
  for (const d of Object.values(drafts)) {
    if (d.kind === 'node' && (
      (activeDraftKey === d.key && activeEditBlock == null)
      || (reviewMode && reviewDisplay === 'markup' && !d.loading && d.md !== d.origMd)
    )) {
      mountedNodeIds.add(d.nodeId)
    }
  }
  const firstPageIdxByNodeId = new Map<string, number>()
  for (const nid of mountedNodeIds) {
    const pIdx = pages.findIndex((p) => p.kind === 'body' && p.items.some((it) => it.sourceNodeId === nid))
    if (pIdx >= 0) firstPageIdxByNodeId.set(nid, pIdx)
  }
  const isSingleBlockActive = activeEditBlock != null && !(reviewMode && reviewDisplay === 'markup')
  const activeBlockHostPageIdx = isSingleBlockActive
    ? pages.findIndex((p) => p.kind === 'body' && p.items.some((it) => (
      it.sourceNodeId === activeEditBlock.nodeId
      && (
        (it.kind !== 'emptyHint' && it.sourceBlockIdx === activeEditBlock.blockIdx)
        || (it.kind === 'emptyHint' && activeEditBlock.blockIdx === 0)
      )
    )))
    : -1
  const editingPageNums: number[] = []
  for (const pIdx of firstPageIdxByNodeId.values()) {
    const p = pages[pIdx]
    if (p != null) editingPageNums.push(p.pageNum)
  }
  if (isSingleBlockActive && activeBlockHostPageIdx >= 0) {
    const p = pages[activeBlockHostPageIdx]
    if (p != null && !editingPageNums.includes(p.pageNum)) editingPageNums.push(p.pageNum)
  }
  editingPageNums.sort((a, b) => a - b)
  const editingPageKey = editingPageNums.join(',')

  // 独立 useLayoutEffect 统一维护编辑页 ResizeObserver：rAF 合并 + >=2px 阈值更新，彻底杜绝 ref 回调 setState 引发的 React #185 死循环
  useLayoutEffect(() => {
    if (editingPageKey === '') {
      editingRoRef.current?.disconnect()
      editingRoRef.current = null
      setEditingInnerHeights((prev) => (Object.keys(prev).length === 0 ? prev : {}))
      return
    }
    const activeSet = new Set(
      editingPageKey.split(',').map((s) => Number(s)).filter((n) => Number.isFinite(n) && n > 0),
    )
    const pending = new Map<number, number>()
    let rafId = 0
    const flushHeights = (): void => {
      rafId = 0
      if (pending.size === 0) return
      const batch = Array.from(pending.entries())
      pending.clear()
      setEditingInnerHeights((prev) => {
        let changed = false
        let next = prev
        for (const [pn, hPx] of batch) {
          const oldH = next[pn]
          if (oldH == null || Math.abs(oldH - hPx) >= 2) {
            if (!changed) {
              next = { ...prev }
              changed = true
            }
            next[pn] = hPx
          }
        }
        return changed ? next : prev
      })
    }
    const scheduleFlush = (): void => {
      if (pending.size === 0 || rafId !== 0) return
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(flushHeights)
      } else {
        flushHeights()
      }
    }
    for (const [pn, el] of editingInnerElsRef.current.entries()) {
      if (!activeSet.has(pn)) continue
      const hPx = Math.ceil(el.offsetHeight)
      if (hPx > 0) pending.set(pn, hPx)
    }
    scheduleFlush()
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        if (rafId !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      }
    }
    const ro = new ResizeObserver((entries) => {
      for (const ent of entries) {
        const el = ent.target as HTMLElement
        const pn = Number(el.getAttribute('data-edit-page') ?? '')
        if (!Number.isFinite(pn) || pn <= 0 || !activeSet.has(pn)) continue
        const hPx = Math.ceil(el.offsetHeight || ent.contentRect.height)
        if (hPx > 0) pending.set(pn, hPx)
      }
      scheduleFlush()
    })
    editingRoRef.current = ro
    for (const [pn, el] of editingInnerElsRef.current.entries()) {
      if (activeSet.has(pn)) ro.observe(el)
    }
    return () => {
      if (rafId !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      ro.disconnect()
      editingRoRef.current = null
    }
  }, [editingPageKey])
  const curPageObj = pages[curPage - 1]
  const isOnCover = curPageObj?.kind === 'cover'
  const isOnToc = curPageObj?.kind === 'toc' && (curPageObj.tocKind == null || curPageObj.tocKind === 'main')
  const isOnLof = curPageObj?.kind === 'toc' && curPageObj.tocKind === 'lof'
  const isOnLot = curPageObj?.kind === 'toc' && curPageObj.tocKind === 'lot'

  const findHits = useMemo<PreviewFindHit[]>(() => {
    if (!findOpen || findQuery === '') return []
    const hits: PreviewFindHit[] = []
    const countedDirtyDrafts = new Set<string>()
    const nodeBodyOcc = new Map<string, number>()
    const nextNodeOcc = (nid: string): number => {
      const cur = nodeBodyOcc.get(nid) ?? 0
      nodeBodyOcc.set(nid, cur + 1)
      return cur
    }
    for (const pg of pages) {
      if (pg.kind !== 'body') continue
      for (let bi = 0; bi < pg.items.length; bi += 1) {
        const it = pg.items[bi]
        const nid = it.sourceNodeId ?? ''
        const draftItem = nid !== '' ? drafts[nid] : undefined
        const isDirtyDraft = draftItem != null && draftItem.kind === 'node' && !draftItem.loading && draftItem.md !== draftItem.origMd
        if (isDirtyDraft) {
          if (it.kind === 'heading' && it.isNodeHeading === true) {
            const p = headingPrefixFor(docFormat, it.level, it.headingNum)
            const txt = p !== '' ? stripLeadingHeadingNumber(it.text) : it.text
            const n = countLiteralOccurrences(txt, findQuery, findCase)
            for (let o = 0; o < n; o += 1) {
              hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, isNodeHeading: true, blockText: txt })
            }
          }
          if (!countedDirtyDrafts.has(nid)) {
            countedDirtyDrafts.add(nid)
            const visible = stripMarkdownBlockMarkers(draftItem.md)
            const n = countLiteralOccurrences(visible, findQuery, findCase)
            for (let o = 0; o < n; o += 1) {
              hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: -1, occInBlock: o, occInNode: o, fromDraft: true })
            }
          }
          continue
        }
        if (it.kind === 'heading') {
          const p = headingPrefixFor(docFormat, it.level, it.headingNum)
          const txt = p !== '' ? stripLeadingHeadingNumber(it.text) : it.text
          const n = countLiteralOccurrences(txt, findQuery, findCase)
          for (let o = 0; o < n; o += 1) {
            if (it.isNodeHeading === true) {
              hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, isNodeHeading: true, blockText: txt })
            } else {
              hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, blockText: txt, occInNode: nextNodeOcc(nid) })
            }
          }
        } else if (it.kind === 'para') {
          const n = countLiteralOccurrences(it.text, findQuery, findCase)
          for (let o = 0; o < n; o += 1) {
            hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, blockText: it.text, occInNode: nextNodeOcc(nid) })
          }
        } else if (it.kind === 'image') {
          if (it.captionLabel != null) {
            const n = countLiteralOccurrences(it.captionLabel, findQuery, findCase)
            for (let o = 0; o < n; o += 1) {
              hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, blockText: it.captionLabel, occInNode: nextNodeOcc(nid) })
            }
          }
          if (it.svgText != null && it.svgText !== '') {
            const n = countLiteralOccurrences(it.svgText, findQuery, findCase)
            for (let o = 0; o < n; o += 1) {
              hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, isSvgText: true, blockText: it.svgText })
            }
          }
        } else if (it.kind === 'table') {
          if (it.captionLabel != null) {
            const n = countLiteralOccurrences(it.captionLabel, findQuery, findCase)
            for (let o = 0; o < n; o += 1) {
              hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, cellKey: 'cap', blockText: it.captionLabel, occInNode: nextNodeOcc(nid) })
            }
          }
          const grid: TableCellSpec[][] = it.cells ?? it.rows.map((r) => r.map((text) => ({ text })))
          for (let ri = 0; ri < grid.length; ri += 1) {
            const row = grid[ri]
            for (let ci = 0; ci < row.length; ci += 1) {
              const cell = row[ci]
              if (cell.merged === true || cell.vmerge === 'continue') continue
              const n = countLiteralOccurrences(cell.text, findQuery, findCase)
              if (n > 0) {
                const ck = String(ri) + ':' + String(ci)
                for (let o = 0; o < n; o += 1) {
                  hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, cellKey: ck, blockText: cell.text, occInNode: nextNodeOcc(nid) })
                }
              }
            }
          }
        }
      }
    }
    return hits
  }, [findOpen, findQuery, findCase, pages, docFormat, drafts])

  const safeFindIdx = findHits.length === 0 ? -1 : ((findIdx % findHits.length) + findHits.length) % findHits.length
  const curFindHit = safeFindIdx >= 0 ? findHits[safeFindIdx] : null

  const scrollCurrentMarkIntoView = (): void => {
    if (typeof requestAnimationFrame !== 'function') return
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const mk = canvasRef.current?.querySelector<HTMLElement>('.sw-ap-mark.cur')
        if (mk != null && typeof mk.scrollIntoView === 'function') {
          mk.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }
      })
    })
  }

  const stepFindHit = (delta: number): void => {
    if (findHits.length === 0) return
    const next = (((safeFindIdx < 0 ? 0 : safeFindIdx) + delta) % findHits.length + findHits.length) % findHits.length
    setFindIdx(next)
    jumpToPage(findHits[next].pageNum)
    scrollCurrentMarkIntoView()
  }

  const ensureNodeDraftsLoaded = async (
    unitIds: string[],
  ): Promise<{ draftsMap: Record<string, NodeDraft>; failedCount: number }> => {
    const uniqueIds = Array.from(new Set(unitIds.filter((id) => id !== '')))
    const draftsMap: Record<string, NodeDraft> = {}
    const toFetch: string[] = []
    for (const nid of uniqueIds) {
      const existing = draftsRef.current[nid]
      if (existing != null && existing.kind === 'node' && !existing.loading) {
        draftsMap[nid] = existing
      } else {
        const st = data?.nodeStates[nid]
        if (st != null && st.isText) toFetch.push(nid)
      }
    }
    let failedCount = 0
    const batchSize = 8
    for (let i = 0; i < toFetch.length; i += batchSize) {
      const chunk = toFetch.slice(i, i + batchSize)
      await Promise.all(chunk.map(async (nid) => {
        const st = data?.nodeStates[nid]
        if (st == null || !st.isText) return
        try {
          const j = await apiGet<{ ok?: boolean; text?: string; error?: string }>(
            API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(nid) + '&full=1',
          )
          if (j.ok !== true || typeof j.text !== 'string') {
            failedCount += 1
            return
          }
          const txt = j.text
          draftsMap[nid] = {
            kind: 'node',
            key: nid,
            nodeId: nid,
            title: st.title,
            headingNum: st.headingNum,
            md: txt,
            origMd: txt,
            note: '',
            focusQuery: '',
            focusTableHint: null,
            focusSeq: 0,
            loading: false,
            err: '',
            imgBusy: false,
            tblEdit: null,
            insertTableTarget: null,
          }
        } catch {
          failedCount += 1
        }
      }))
    }
    return { draftsMap, failedCount }
  }

  const commitDraftReplaceChanges = (
    updatedDrafts: Record<string, NodeDraft>,
    changes: HistoryChange[],
    label: string,
    totalCount: number,
  ): void => {
    if (changes.length === 0) return
    pushBatchHistory(undoStackRef.current, changes, label)
    redoStackRef.current = []
    draftsRef.current = { ...draftsRef.current, ...updatedDrafts }
    setDrafts((prev) => ({ ...prev, ...updatedDrafts }))
    if (viewMode !== 'edit') setViewMode('edit')
    setHistVer((v) => v + 1)
    props.toast(
      '已在草稿中替换 ' + String(changes.length) + ' 个章节共 ' + String(totalCount) + ' 处（可 Ctrl+Z 撤回，点「保存修改」落盘）',
    )
  }

  const handleReplaceCurrentHit = async (): Promise<void> => {
    if (findQuery === '' || curFindHit == null || findReplaceBusy) return
    if (curFindHit.isNodeHeading === true || curFindHit.isSvgText === true) {
      props.toast('节点标题请直接点击标题修改，正文外内容暂不自动替换')
      return
    }
    const nid = curFindHit.nodeId
    const st = nid !== '' ? data?.nodeStates[nid] : undefined
    if (nid === '' || st == null || !st.isText) {
      props.toast('节点标题请直接点击标题修改，正文外内容暂不自动替换')
      return
    }
    activeEditorFlushRef.current?.()
    setFindReplaceBusy(true)
    try {
      const { draftsMap, failedCount } = await ensureNodeDraftsLoaded([nid])
      const draft = draftsMap[nid]
      if (draft == null) {
        props.toast(failedCount > 0 ? '读取章节内容失败，未能替换' : '未找到可替换的正文草稿')
        return
      }
      const res = replaceHitInMarkdown(draft.md, findQuery, findReplaceText, {
        occInNode: curFindHit.occInNode ?? curFindHit.occInBlock,
        caseSensitive: findCase,
        blockText: curFindHit.blockText,
        occInBlock: curFindHit.occInBlock,
        fromDraft: curFindHit.fromDraft,
      })
      if (!res.replaced || res.next === draft.md) {
        props.toast('当前高亮位于自动编号或正文外内容，暂不支持自动替换')
        return
      }
      const nextDraft: NodeDraft = { ...draft, md: res.next, err: '' }
      commitDraftReplaceChanges(
        { [nid]: nextDraft },
        [{ key: nid, beforeMd: draft.md, afterMd: res.next }],
        '替换本处',
        1,
      )
      // 替换后自动跳向下一处命中：若替换文本本身也包含查询词，则跳过刚替换的次数
      const selfHits = countLiteralOccurrences(findReplaceText, findQuery, findCase)
      if (selfHits > 0) {
        setFindIdx(safeFindIdx + selfHits)
      }
      scrollCurrentMarkIntoView()
    } catch (e) {
      props.toast('替换失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setFindReplaceBusy(false)
    }
  }

  const executePreviewReplace = async (
    unitIds: string[],
    query: string,
    replacement: string,
    label: '替换本节' | '全部替换' = '全部替换',
  ): Promise<void> => {
    if (query === '' || unitIds.length === 0 || findReplaceBusy) return
    activeEditorFlushRef.current?.()
    setFindReplaceBusy(true)
    try {
      const uniqueIds = Array.from(new Set(unitIds.filter((id) => id !== '')))
      const { draftsMap, failedCount } = await ensureNodeDraftsLoaded(uniqueIds)
      const updatedDrafts: Record<string, NodeDraft> = {}
      const changes: HistoryChange[] = []
      let totalCount = 0
      for (const nid of uniqueIds) {
        const d = draftsMap[nid]
        if (d == null) continue
        const r = replaceAllLiteral(d.md, query, replacement, findCase)
        if (r.count > 0 && r.next !== d.md) {
          updatedDrafts[nid] = { ...d, md: r.next, err: '' }
          changes.push({ key: nid, beforeMd: d.md, afterMd: r.next })
          totalCount += r.count
        }
      }
      if (totalCount > 0 && changes.length > 0) {
        commitDraftReplaceChanges(updatedDrafts, changes, label, totalCount)
      } else if (failedCount > 0) {
        props.toast('读取章节内容失败，未能完成替换')
      } else if (label === '替换本节' && curFindHit?.isNodeHeading === true) {
        props.toast('节点标题请直接点击标题修改，本节正文中未找到可替换项')
      } else {
        props.toast('未找到可替换的匹配项')
      }
    } catch (e) {
      props.toast('替换失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setFindReplaceBusy(false)
      setFindReplaceConfirm(null)
    }
  }

  const handleReplaceCurrentNode = (): void => {
    if (findQuery === '' || curFindHit == null || curFindHit.nodeId === '') return
    void executePreviewReplace([curFindHit.nodeId], findQuery, findReplaceText, '替换本节')
  }

  const handleRequestReplaceAll = (): void => {
    if (findQuery === '' || findReplaceBusy) return
    const idSet = new Set<string>()
    for (const hit of findHits) {
      if (hit.nodeId !== '' && hit.isNodeHeading !== true && hit.isSvgText !== true) idSet.add(hit.nodeId)
    }
    for (const d of Object.values(draftsRef.current)) {
      if (d.kind === 'node' && !d.loading && countLiteralOccurrences(d.md, findQuery, findCase) > 0) {
        idSet.add(d.nodeId)
      }
    }
    const unitIds = Array.from(idSet)
    if (unitIds.length === 0) {
      props.toast('当前全文正文中没有可替换的匹配项')
      return
    }
    setFindReplaceConfirm({ unitIds, nodeCount: unitIds.length, query: findQuery, replacement: findReplaceText })
  }

  return h('div', {
    className: 'sw-ap-mask' + (isFullscreen ? ' is-fullscreen' : ''),
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': '合稿全文预览',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDownRef.current = e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      if (maskDownRef.current && e.target === e.currentTarget && editNode == null && !editCoverOpen && svgEditTarget == null && props.suspended !== true) {
        requestClosePreview()
      }
      maskDownRef.current = false
    },
  },
    h('div', { className: 'sw-ap-dialog' + (isFullscreen ? ' is-fullscreen' : ''), ref: dialogRef },
      // 顶部工具栏（中性灰槽白卡分段 + 幽灵次级按钮 + 唯一主蓝「确认合稿」）
      h('div', { className: 'sw-ap-top' },
        h('div', { className: 'sw-ap-top-l' },
          h('button', {
            type: 'button',
            className: 'sw-ap-ghost sw-ap-iconbtn' + (tocOpen ? ' on' : ''),
            title: tocOpen ? '收起左侧目录' : '展开左侧目录',
            'aria-label': tocOpen ? '收起左侧目录' : '展开左侧目录',
            onClick: () => setTocOpen((v) => !v),
          },
            h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
              h('rect', { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2, stroke: 'currentColor', strokeWidth: 1.3 }),
              h('line', { x1: 5.5, y1: 2.5, x2: 5.5, y2: 13.5, stroke: 'currentColor', strokeWidth: 1.3 }),
            ),
          ),
          h('span', { className: 'sw-ap-title' }, '合稿全文预览'),
          warnCount > 0 || unconfCount > 0
            ? (() => {
              const badgeParts: string[] = []
              if (warnCount > 0) badgeParts.push(String(warnCount) + ' 提醒')
              if (unconfCount > 0) badgeParts.push(String(unconfCount) + ' 节未确认')
              const unconfItems = (data?.tocItems ?? []).filter((t) => {
                if (t.isSubHeading || t.isFigure) return false
                const st = data?.nodeStates[t.parentNodeId ?? t.id]
                if (st == null || st.kind === 'module') return false
                return !t.confirmed || (t.reconfirm !== '' && t.reconfirm !== 'none')
              })
              return h('div', { className: 'sw-ap-warnwrap' },
                h('button', {
                  ref: warnBtnRef,
                  type: 'button',
                  className: 'sw-ap-amber-badge',
                  title: '点击查看合稿提醒与未确认章节明细',
                  onClick: toggleWarnOpen,
                }, badgeParts.join(' · ')),
                warnOpen
                  ? h('div', {
                    className: 'sw-ap-warndrop',
                    style: { top: String(warnPos.top) + 'px', left: String(warnPos.left) + 'px' },
                  },
                    warnCount > 0
                      ? [
                        h('div', { key: 'wh', className: 'sw-ap-warndrop-h' }, '合稿提醒（' + String(warnCount) + '，点击定位章节）'),
                        ...data!.warnings.map((w, wi) => h('div', {
                          key: 'w-' + String(wi),
                          className: 'sw-ap-warnitem',
                          onClick: () => jumpFromWarning(w),
                        }, String(wi + 1) + '. ' + w)),
                      ]
                      : null,
                    unconfCount > 0
                      ? [
                        h('div', { key: 'uh', className: 'sw-ap-warndrop-h', style: warnCount > 0 ? { marginTop: '6px' } : undefined },
                          '待确认章节（' + String(unconfCount) + '，点击跳转核对）'),
                        ...(unconfItems.length > 0
                          ? unconfItems.slice(0, 30).map((it) => {
                            const p = headingPrefixFor(docFormat, it.level, it.headingNum)
                            const label = p !== '' ? p + stripLeadingHeadingNumber(it.title) : it.title
                            return h('div', {
                              key: 'u-' + it.id,
                              className: 'sw-ap-warnitem',
                              onClick: () => { setWarnOpen(false); jumpToNode(it.id) },
                            }, label)
                          })
                          : [h('div', { key: 'u-more', className: 'sw-ap-warnitem', onClick: () => setWarnOpen(false) },
                            '尚有 ' + String(unconfCount) + ' 节未确认，可右键正文确认或点「确认合稿」统一确认')]),
                      ]
                      : null,
                  )
                  : null,
              )
            })()
            : null,
        ),
        // 中窄屏（<=1320px）整块折为对称第 2 行工具子栏；手机端（<=768px）由 HScrollBar 承接单行横滑与渐隐引导
        h(HScrollBar, { className: 'sw-ap-top-tools', innerClassName: 'sw-ap-top-tools-in', size: 'none', fadeBg: '#f8fafc' },
          h('div', { className: 'sw-ap-top-c' },
          h('div', { className: 'sw-ap-seg', role: 'group', 'aria-label': '浏览、编辑与审阅模式切换' },
            h('button', {
              type: 'button',
              className: 'sw-ap-seg-b' + (!reviewMode && viewMode === 'browse' ? ' on' : ''),
              title: '浏览模式（双击任意正文块/表格/封面仍可就地直编）',
              onClick: () => {
                captureExitAnchor(activeDraftKey)
                frozenDraftRef.current = null
                setActiveEditBlock(null)
                setReviewMode(false)
                setViewMode('browse')
                setActiveDraftKey('')
                setActiveStaticNodeId('')
              },
            }, '浏览'),
            h('button', {
              type: 'button',
              className: 'sw-ap-seg-b' + (!reviewMode && viewMode === 'edit' ? ' on' : ''),
              title: '直接编辑模式：点击仿真 A4 纸页内任意正文块/表格/封面/页眉页脚就地 WYSIWYG 编辑',
              onClick: () => {
                setReviewMode(false)
                setViewMode('edit')
              },
            }, '编辑'),
            h('button', {
              type: 'button',
              className: 'sw-ap-seg-b' + (reviewMode ? ' on' : ''),
              'aria-label': '审阅修订',
              title: '审阅修订模式：实时留痕展示人工修改与 AI 润色差异，确认合稿时自动预勾选 Word 修订留痕版',
              onClick: () => {
                setReviewMode(true)
                setViewMode('edit')
              },
            }, '审阅'),
          ),
          !reviewMode && viewMode === 'edit' && activeDraft != null && activeDraft.kind === 'cover'
            ? [
              h('span', { key: 'cov-rm-sep', className: 'sw-ap-top-sep', 'aria-hidden': 'true' }),
              h('div', { key: 'cov-rm-seg', className: 'sw-ap-seg', role: 'group', 'aria-label': '封面渲染态' },
                h('button', {
                  type: 'button',
                  className: 'sw-ap-seg-b' + (activeDraft.renderMode === 'values' ? ' on' : ''),
                  title: '实值态：使用项目表单字段实时渲染封面内容',
                  onClick: () => {
                    const cur = draftsRef.current.__cover__
                    if (cur?.kind === 'cover') draftsRef.current = { ...draftsRef.current, __cover__: { ...cur, renderMode: 'values' } }
                    setDrafts((prev) => {
                      const c = prev.__cover__
                      return c?.kind === 'cover' ? { ...prev, __cover__: { ...c, renderMode: 'values' } } : prev
                    })
                    void refreshInlineCoverPreview(activeDraft.md, 'values')
                  },
                }, '实值态'),
                h('button', {
                  type: 'button',
                  className: 'sw-ap-seg-b' + (activeDraft.renderMode === 'placeholder' ? ' on' : ''),
                  title: '占位态：直接展示 {{...}} 变量占位符，便于直观编辑模板字段',
                  onClick: () => {
                    const cur = draftsRef.current.__cover__
                    if (cur?.kind === 'cover') draftsRef.current = { ...draftsRef.current, __cover__: { ...cur, renderMode: 'placeholder' } }
                    setDrafts((prev) => {
                      const c = prev.__cover__
                      return c?.kind === 'cover' ? { ...prev, __cover__: { ...c, renderMode: 'placeholder' } } : prev
                    })
                    void refreshInlineCoverPreview(activeDraft.md, 'placeholder')
                  },
                }, '占位态'),
              ),
            ]
            : null,
          isMobile
            ? null
            : h('div', { className: 'sw-ap-seg', role: 'group', 'aria-label': '纸页铺排模式' },
              (['single', 'multi'] as PreviewLayoutMode[]).map((m) => h('button', {
                key: m,
                type: 'button',
                className: 'sw-ap-seg-b' + (effectiveLayout === m ? ' on' : ''),
                onClick: () => switchLayout(m),
              }, m === 'single' ? '单页' : '多页')),
            ),
          h('div', { className: 'sw-ap-zoom', role: 'group', 'aria-label': '缩放控制' },
            h('button', {
              type: 'button',
              className: 'sw-ap-ghost sw-ap-iconbtn',
              title: '缩小（Ctrl+滚轮）',
              'aria-label': '缩小',
              onClick: () => { fitWidthModeRef.current = false; setZoom((z) => Math.max(0.35, Math.round((z - 0.1) * 100) / 100)) },
            }, '−'),
            h('select', {
              className: 'sw-ap-zsel-bare',
              'aria-label': '缩放比例',
              value: String(ZOOM_STEPS.reduce((a, b) => (Math.abs(b - zoom) < Math.abs(a - zoom) ? b : a))),
              onChange: (e: { target: { value: string } }) => {
                if (e.target.value === '__fit__') { fitWidth(layout); return }
                fitWidthModeRef.current = false
                setZoom(Number(e.target.value) || 1)
              },
            },
              h('option', { key: '__fit__', value: '__fit__' }, '适合宽度'),
              ...ZOOM_STEPS.map((z) => h('option', { key: String(z), value: String(z) }, String(Math.round(z * 100)) + '%')),
            ),
            h('button', {
              type: 'button',
              className: 'sw-ap-ghost sw-ap-iconbtn',
              title: '放大（Ctrl+滚轮）',
              'aria-label': '放大',
              onClick: () => { fitWidthModeRef.current = false; setZoom((z) => clampPreviewZoom(z + 0.1, PREVIEW_ZOOM_MIN, PREVIEW_ZOOM_MAX)) },
            }, '+'),
          ),
          h('span', { className: 'sw-ap-pgctrl' },
            h('input', {
              type: 'text',
              className: 'sw-ap-pgin',
              value: pageInput,
              'aria-label': '当前页码',
              onInput: (e: { target: { value: string } }) => setPageInput(e.target.value.replace(/[^\d]/g, '')),
              onKeyDown: (e: { key: string }) => {
                if (e.key === 'Enter') {
                  const n = Number(pageInput)
                  if (Number.isFinite(n) && n >= 1) jumpToPage(n)
                }
              },
              onBlur: () => setPageInput(String(curPage)),
            }),
            ' / ' + String(totalPages),
          ),
          ),
          h('div', { className: 'sw-ap-top-r-tools' },
            h('button', {
              type: 'button',
              className: 'sw-ap-btn' + (findOpen && !findReplaceOpen ? ' on' : ''),
              title: '全文查找（Ctrl+F）',
              'aria-label': '全文查找',
              onClick: () => {
                if (findOpen && !findReplaceOpen) {
                  setFindOpen(false)
                  return
                }
                setFindOpen(true)
                setFindReplaceOpen(false)
                if (typeof requestAnimationFrame === 'function') {
                  requestAnimationFrame(() => { findInRef.current?.focus(); findInRef.current?.select() })
                }
              },
            }, h(UiIcon, { name: 'search' }), '查找'),
            h('button', {
              type: 'button',
              className: 'sw-ap-btn' + (findOpen && findReplaceOpen ? ' on' : ''),
              title: '全文替换（Ctrl+H）',
              'aria-label': '全文替换',
              onClick: () => {
                if (findOpen && findReplaceOpen) {
                  setFindOpen(false)
                  setFindReplaceOpen(false)
                  return
                }
                setFindOpen(true)
                setFindReplaceOpen(true)
                if (typeof requestAnimationFrame === 'function') {
                  requestAnimationFrame(() => {
                    if (findQueryRef.current === '') {
                      findInRef.current?.focus()
                      findInRef.current?.select()
                    } else {
                      replaceInRef.current?.focus()
                      replaceInRef.current?.select()
                    }
                  })
                }
              },
            }, h(UiIcon, { name: 'replace' }), '替换'),
            h('button', {
              type: 'button',
              className: 'sw-ap-btn' + (commentsOpen ? ' on' : ''),
              title: commentsOpen ? '收起全局批注侧栏' : '展开全局批注侧栏（查看、筛选与定位全项目批注）',
              'aria-label': '全局批注',
              onClick: () => {
                const next = !commentsOpen
                setCommentsOpen(next)
                if (next) void loadProjectComments(true)
              },
            },
              '批注',
              openCommentCount > 0 ? h('span', { className: 'sw-ap-cmt-cnt' }, String(openCommentCount)) : null,
            ),
            formatList.length > 0
              ? h('div', {
                className: 'sw-ap-fmtbox',
                title: '切换当前项目的正文排版与合稿格式',
              },
                h('span', { className: 'sw-ap-fmtlbl' }, '排版格式'),
                h('select', {
                  className: 'sw-ap-fmtsel',
                  'aria-label': '排版格式',
                  title: '切换当前项目的正文排版与合稿格式',
                  value: docFormat?.id ?? '',
                  disabled: formatBusy,
                  onChange: (e: { target: { value: string } }) => { void switchProjectFormat(e.target.value) },
                },
                  docFormat != null && !formatList.some((f) => f.id === docFormat.id)
                    ? h('option', { key: '__cur__', value: docFormat.id }, docFormat.name)
                    : null,
                  ...formatList.map((f) => h('option', { key: f.id, value: f.id }, f.name)),
                ),
              )
              : null,
            h('button', {
              type: 'button',
              className: 'sw-ap-btn',
              title: '查看或打开历史已生成的 Word / PDF 成稿',
              onClick: () => (props.onOpenFiles ?? props.onProceedAssemble)(),
            },
              h('svg', {
                width: 14,
                height: 14,
                viewBox: '0 0 16 16',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.5,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                'aria-hidden': 'true',
              },
                h('path', { d: 'M2.5 4.5A1.5 1.5 0 0 1 4 3h2.4l1.2 1.5H12A1.5 1.5 0 0 1 13.5 6v5.5A1.5 1.5 0 0 1 12 13H4a1.5 1.5 0 0 1-1.5-1.5v-7z' }),
              ),
              '历史成稿',
            ),
          ),
        ),
        // 始终固定在第一行最右侧：确认合稿 + 全屏 + × 关闭按钮（<=1320px 绝不掉到第二行）
        h('div', { className: 'sw-ap-top-r' },
          h('button', {
            type: 'button',
            className: 'sw-ap-pri',
            title: unconfCount > 0
              ? '尚有 ' + String(unconfCount) + ' 节未确认，点击仍可进入合稿弹窗查看与处理'
              : '打开合稿弹窗，确认生成 Word 成品',
            onClick: () => props.onProceedAssemble({ trackChanges: reviewMode }),
          }, '确认合稿'),
          isMobile
            ? null
            : h('button', {
              type: 'button',
              className: 'sw-ap-ghost sw-ap-iconbtn' + (fullscreen ? ' on' : ''),
              title: fullscreen ? '退出全屏 (Esc)' : '全屏预览',
              'aria-label': fullscreen ? '退出全屏' : '全屏预览',
              onClick: () => setFullscreen((v) => !v),
            },
              fullscreen
                ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                  h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }),
                )
                : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                  h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' }),
                ),
            ),
          h('button', {
            type: 'button',
            className: 'sw-ap-ghost sw-ap-iconbtn',
            title: '关闭（Esc）',
            'aria-label': '关闭合稿全文预览',
            onClick: requestClosePreview,
          }, '×'),
        ),
      ),
      // 审阅修订模式状态条
      reviewMode
        ? h('div', { className: 'sw-ap-rev-bar', role: 'region', 'aria-label': '审阅修订控制栏' },
          h('strong', null, '审阅中'),
          h('span', null, '已追踪 ' + String(dirtyCount) + ' 处修改（人工改字与 AI 润色均实时留痕；点击「确认合稿」将自动勾选 Word 修订留痕版）'),
          h('span', { className: 'sw-grow' }),
          h('div', { className: 'sw-ap-seg', role: 'group', 'aria-label': '审阅展示方式' },
            h('button', {
              type: 'button',
              className: 'sw-ap-seg-b' + (reviewDisplay === 'markup' ? ' on' : ''),
              onClick: () => setReviewDisplay('markup'),
            }, '显示修订'),
            h('button', {
              type: 'button',
              className: 'sw-ap-seg-b' + (reviewDisplay === 'clean' ? ' on' : ''),
              onClick: () => setReviewDisplay('clean'),
            }, '预览净稿'),
          ),
        )
        : null,
      // 编辑态常驻固定高度单行统一可滑动功能区（格式工具条与撤销/重做/放弃/保存整合进同一横向轨道）
      viewMode === 'edit'
        ? (() => {
          const hasCoverRibbonHost = !reviewMode && activeDraft != null && activeDraft.kind === 'cover' && !activeDraft.loading
          const hasNodeRibbonHost = activeDraft != null && activeDraft.kind === 'node' && !activeDraft.loading && (isSingleBlockActive || mountedNodeIds.has(activeDraft.nodeId))
          const hasRibbonHost = hasNodeRibbonHost || hasCoverRibbonHost
          return h('div', { className: 'sw-ap-ribbon', role: 'region', 'aria-label': '直编格式与保存功能区' },
            h('div', { className: 'sw-ap-ribbon-track' },
              h('div', {
                className: 'sw-ribbon-slot sw-ap-ribbon-slot',
                ref: setRibbonSlotEl,
                style: hasRibbonHost ? undefined : { display: 'none' },
              }),
              !hasRibbonHost
                ? h(RibbonPlaceholderBar, { hint: '点击下方任意段落、标题或表格开始编辑' })
                : null,
              h('div', { className: 'sw-ap-ribbon-acts' },
                h('span', { className: 'sw-ribbon-div', 'aria-hidden': 'true' }),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: !canUndo || savingAll,
                  title: '撤销上一步编辑（Ctrl+Z）',
                  onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
                  onClick: performUndo,
                }, '↶ 撤销'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: !canRedo || savingAll,
                  title: '重做（Ctrl+Y / Ctrl+Shift+Z）',
                  onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
                  onClick: performRedo,
                }, '↷ 重做'),
                dirtyCount > 0
                  ? h('span', { className: 'sw-ap-draft-pill' }, '未保存 ' + String(dirtyCount) + ' 处')
                  : null,
                activeDraft != null && activeDraft.err !== ''
                  ? h('span', { className: 'sw-ap-inline-bar-err', title: activeDraft.err }, activeDraft.err)
                  : null,
                saveAllErr !== '' ? h('span', { className: 'sw-ap-inline-bar-err', title: saveAllErr }, saveAllErr) : null,
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: savingAll || (dirtyCount === 0 && !canUndo && !canRedo),
                  title: '放弃所有未保存的封面与正文改动',
                  onClick: discardAllDrafts,
                }, '放弃修改'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: savingAll || dirtyCount === 0,
                  title: '保存已修改的封面与正文节点（Ctrl+S）',
                  onClick: () => { requestSaveAllDrafts() },
                }, savingAll ? '保存中…' : (dirtyCount > 0 ? '保存修改 (' + String(dirtyCount) + ')' : '保存修改')),
              ),
            ),
          )
        })()
        : (dirtyCount > 0 || saveAllErr !== ''
          ? h('div', { className: 'sw-ap-draftbar', role: 'region', 'aria-label': '未保存改动操作栏' },
            dirtyCount > 0
              ? h('span', { className: 'sw-ap-draft-pill' }, '未保存 ' + String(dirtyCount) + ' 处')
              : null,
            h('span', { className: 'sw-grow' }),
            saveAllErr !== '' ? h('span', { className: 'sw-ap-inline-bar-err', title: saveAllErr }, saveAllErr) : null,
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: savingAll || dirtyCount === 0,
              title: '放弃所有未保存的封面与正文改动',
              onClick: discardAllDrafts,
            }, '放弃修改'),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: savingAll || dirtyCount === 0,
              title: '保存已修改的封面与正文节点（Ctrl+S）',
              onClick: () => { requestSaveAllDrafts() },
            }, savingAll ? '保存中…' : (dirtyCount > 0 ? '保存修改 (' + String(dirtyCount) + ')' : '保存修改')),
          )
          : null),
    // 主体：左侧目录（<900px 自动收起并以浮层抽屉覆盖）+ 右侧仿真 A4 画布
    h('div', { className: 'sw-ap-main' + (tocDrawerMode ? ' is-toc-drawer' : '') + (commentsDrawerMode ? ' is-cmt-drawer' : '') },
      tocOpen && tocDrawerMode
        ? h('div', {
          className: 'sw-ap-toc-mask',
          'aria-hidden': 'true',
          onClick: () => setTocOpen(false),
        })
        : null,
      tocOpen
        ? h('aside', { className: 'sw-ap-toc' + (tocDrawerMode ? ' is-drawer' : '') },
          h('div', { className: 'sw-ap-toc-h' },
            h('span', { className: 'sw-ap-toc-ht' }, '文档目录' + (data != null ? '（' + String(data.tocItems.length) + '）' : '')),
            data != null && tocMeta.hasChildrenSet.size > 0
              ? h('div', { className: 'sw-ap-toc-hacts' },
                h('button', {
                  type: 'button',
                  className: 'sw-ap-toc-hbtn',
                  disabled: !tocCollapseState.hasAnyCollapsed,
                  title: !tocCollapseState.hasAnyCollapsed
                    ? '已展开全部层级'
                    : (tocCollapseState.hasCollapsedL1 && tocCollapseState.hasL2WithChildren ? '展开到二级目录' : '展开全部层级'),
                  onClick: expandTocStep,
                }, '展开'),
                h('button', {
                  type: 'button',
                  className: 'sw-ap-toc-hbtn',
                  disabled: !tocCollapseState.hasExpandedL1Plus,
                  title: !tocCollapseState.hasExpandedL1Plus
                    ? '已收起到一级章'
                    : (tocCollapseState.hasExpandedL2Plus
                      ? '收起到二级目录'
                      : (tocCollapseState.hasL2WithChildren ? '继续收起到一级章' : '收起到一级章')),
                  onClick: collapseTocStep,
                }, '收起'),
              )
              : null,
          ),
          h('div', { className: 'sw-ap-toc-b' },
            firstCoverPage != null
              ? h('div', {
                key: 'toc-__cover__',
                className: 'sw-ap-toci sw-ap-toci-sys' + (isOnCover ? ' on' : ''),
                style: { paddingLeft: '6px' },
                title: '跳转到封面（第 ' + String(firstCoverPage) + ' 页）',
                onClick: () => { setHlNodeId(''); jumpToPage(firstCoverPage); if (tocDrawerMode) setTocOpen(false) },
              },
                h('span', { className: 'sw-ap-toc-caret-sp', 'aria-hidden': 'true' }),
                h('span', { className: 'sw-ap-dot sys' }),
                h('span', { className: 'sw-ap-tocilbl' }, '封面'),
              )
              : null,
            firstTocPage != null
              ? h('div', {
                key: 'toc-__toc__',
                className: 'sw-ap-toci sw-ap-toci-sys' + (isOnToc ? ' on' : ''),
                style: { paddingLeft: '6px' },
                title: '跳转到目录页（第 ' + String(firstTocPage) + ' 页）',
                onClick: () => { setHlNodeId(''); jumpToPage(firstTocPage); if (tocDrawerMode) setTocOpen(false) },
              },
                h('span', { className: 'sw-ap-toc-caret-sp', 'aria-hidden': 'true' }),
                h('span', { className: 'sw-ap-dot sys' }),
                h('span', { className: 'sw-ap-tocilbl' }, '目录'),
              )
              : null,
            firstLofPage != null
              ? h('div', {
                key: 'toc-__lof__',
                className: 'sw-ap-toci sw-ap-toci-sys' + (isOnLof ? ' on' : ''),
                style: { paddingLeft: '6px' },
                title: '跳转到' + (docFormat?.toc?.listOfFiguresTitle?.trim() || '图目录') + '（第 ' + String(firstLofPage) + ' 页）',
                onClick: () => { setHlNodeId(''); jumpToPage(firstLofPage); if (tocDrawerMode) setTocOpen(false) },
              },
                h('span', { className: 'sw-ap-toc-caret-sp', 'aria-hidden': 'true' }),
                h('span', { className: 'sw-ap-dot sys' }),
                h('span', { className: 'sw-ap-tocilbl' }, docFormat?.toc?.listOfFiguresTitle?.trim() || '图目录'),
              )
              : null,
            firstLotPage != null
              ? h('div', {
                key: 'toc-__lot__',
                className: 'sw-ap-toci sw-ap-toci-sys' + (isOnLot ? ' on' : ''),
                style: { paddingLeft: '6px' },
                title: '跳转到' + (docFormat?.toc?.listOfTablesTitle?.trim() || '表目录') + '（第 ' + String(firstLotPage) + ' 页）',
                onClick: () => { setHlNodeId(''); jumpToPage(firstLotPage); if (tocDrawerMode) setTocOpen(false) },
              },
                h('span', { className: 'sw-ap-toc-caret-sp', 'aria-hidden': 'true' }),
                h('span', { className: 'sw-ap-dot sys' }),
                h('span', { className: 'sw-ap-tocilbl' }, docFormat?.toc?.listOfTablesTitle?.trim() || '表目录'),
              )
              : null,
            (firstCoverPage != null || firstTocPage != null || firstLofPage != null || firstLotPage != null) && data != null && data.tocItems.length > 0
              ? h('div', { className: 'sw-ap-toc-sep' })
              : null,
            data == null || data.tocItems.length === 0
              ? h('div', { className: 'sw-dim', style: { padding: '12px' } }, loading ? '加载中…' : '暂无目录项')
              : data.tocItems.map((it) => {
                if (isTocHiddenByAncestor(it.id)) return null
                const hasChildren = tocMeta.hasChildrenSet.has(it.id)
                const isCollapsed = hasChildren && collapsedToc.has(it.id)
                const stateOwner = data.nodeStates[it.parentNodeId ?? it.id]
                const isUnconf = !it.isFigure && stateOwner?.kind !== 'module'
                  && (!it.confirmed || (it.reconfirm !== '' && it.reconfirm !== 'none'))
                const isEmpty = !it.hasOutput
                const dotCls = isEmpty ? 'empty' : isUnconf ? 'unconf' : 'ok'
                const dotTitle = isEmpty ? '暂无正文' : isUnconf ? '未确认' : '已就绪'
                return h('div', {
                  key: 'toc-' + it.id,
                  className: 'sw-ap-toci' + (hlNodeId === it.id ? ' on' : ''),
                  style: { paddingLeft: String(6 + (Math.min(7, it.level) - 1) * 12) + 'px' },
                  title: (() => {
                    const p = headingPrefixFor(docFormat, it.level, it.headingNum)
                    return (p !== '' ? p + stripLeadingHeadingNumber(it.title) : it.title) + '（' + dotTitle + '）'
                  })(),
                  onClick: () => { jumpToNode(it.id); if (tocDrawerMode) setTocOpen(false) },
                },
                  hasChildren
                    ? h('button', {
                      type: 'button',
                      className: 'sw-ap-toc-caret',
                      title: isCollapsed ? '展开子级' : '折叠子级',
                      'aria-label': isCollapsed ? '展开子级' : '折叠子级',
                      onClick: (e: { stopPropagation(): void }) => {
                        e.stopPropagation()
                        toggleTocBranch(it.id)
                      },
                    }, isCollapsed ? '▸' : '▾')
                    : h('span', { className: 'sw-ap-toc-caret-sp', 'aria-hidden': 'true' }),
                  h('span', { className: 'sw-ap-dot ' + dotCls }),
                  h('span', { className: 'sw-ap-tocilbl' }, (() => {
                    const p = headingPrefixFor(docFormat, it.level, it.headingNum)
                    return p !== '' ? p + stripLeadingHeadingNumber(it.title) : it.title
                  })()),
                  !it.isSubHeading && (openCommentsByNode.get(it.id)?.length ?? 0) > 0
                    ? h('button', {
                      type: 'button',
                      className: 'sw-ap-toc-cmt',
                      title: '查看本节 ' + String(openCommentsByNode.get(it.id)?.length ?? 0) + ' 条未处理批注',
                      onClick: (e: { stopPropagation(): void }) => {
                        e.stopPropagation()
                        if (tocDrawerMode) setTocOpen(false)
                        focusCommentsForNode(it.id)
                      },
                    }, String(openCommentsByNode.get(it.id)?.length ?? 0))
                    : null,
                )
              }),
          ),
        )
        : null,
      h('div', { className: 'sw-ap-canvas-wrap' },
        loadingInlineNodeId !== ''
          ? h('div', { className: 'sw-ap-inline-loading-pill', role: 'status', 'aria-live': 'polite' }, '正在打开章节编辑…')
          : null,
        findOpen
          ? h('div', { className: 'sw-ap-findbar', role: 'search', 'aria-label': findReplaceOpen ? '全文预览替换' : '全文预览查找' },
            h('div', { className: 'sw-ap-findrow' },
              h('input', {
                ref: findInRef,
                type: 'text',
                className: 'sw-ap-findin',
                value: findQuery,
                placeholder: '查找全文…',
                'aria-label': '查找内容',
                onInput: (e: { target: { value: string } }) => {
                  setFindQuery(e.target.value)
                  setFindIdx(0)
                },
                onKeyDown: (e: KeyboardEvent) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    stepFindHit(e.shiftKey ? -1 : 1)
                  }
                },
              }),
              h('span', { className: 'sw-ap-findcnt' }, findHits.length > 0 ? String(safeFindIdx + 1) + ' / ' + String(findHits.length) : '0 / 0'),
              h('button', {
                type: 'button',
                className: 'sw-mini' + (findCase ? ' on' : ''),
                title: '区分大小写',
                'aria-label': '区分大小写',
                onClick: () => { setFindCase((v) => !v); setFindIdx(0) },
              }, 'Aa'),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: findHits.length === 0,
                title: '上一处（Shift+Enter）',
                'aria-label': '上一处',
                onClick: () => stepFindHit(-1),
              }, '上一处'),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: findHits.length === 0,
                title: '下一处（Enter）',
                'aria-label': '下一处',
                onClick: () => stepFindHit(1),
              }, '下一处'),
              h('button', {
                type: 'button',
                className: 'sw-x',
                title: '关闭查找（Esc）',
                'aria-label': '关闭查找',
                onClick: () => { setFindOpen(false); setFindReplaceOpen(false) },
              }, '×'),
            ),
            findReplaceOpen
              ? h('div', { className: 'sw-ap-findrow' },
                h('input', {
                  ref: replaceInRef,
                  type: 'text',
                  className: 'sw-ap-findin',
                  value: findReplaceText,
                  placeholder: '替换为…',
                  'aria-label': '替换为',
                  onInput: (e: { target: { value: string } }) => setFindReplaceText(e.target.value),
                  onKeyDown: (e: KeyboardEvent) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void handleReplaceCurrentHit()
                    }
                  },
                }),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: findReplaceBusy || findQuery === '' || curFindHit == null,
                  title: '仅替换当前高亮的这一处匹配（Enter）',
                  onClick: () => { void handleReplaceCurrentHit() },
                }, '替换本处'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: findReplaceBusy || findQuery === '' || curFindHit == null || curFindHit.nodeId === '',
                  title: '替换当前命中所在章节的全部匹配（写入草稿池）',
                  onClick: handleReplaceCurrentNode,
                }, '替换本节'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini pri',
                  disabled: findReplaceBusy || findQuery === '' || findHits.length === 0,
                  title: '在所有命中章节中批量替换全部匹配（写入草稿池，可 Ctrl+Z 撤回）',
                  onClick: handleRequestReplaceAll,
                }, findReplaceBusy ? '替换中…' : '全部替换'),
              )
              : null,
          )
          : null,
        h('div', {
          className: 'sw-ap-canvas' + (viewMode === 'edit' ? ' edit-mode' : '') + (loadingInlineNodeId !== '' ? ' inline-loading' : ''),
          ref: canvasRef,
          onScroll: syncScrollState,
          onContextMenu: handleContextMenu,
        },
        loading
          ? h('div', { className: 'sw-ap-state' }, '正在排版生成全文预览…')
          : err !== ''
            ? h('div', { className: 'sw-ap-state err' }, '加载全文预览失败：' + err)
            : pages.length === 0
              ? h('div', { className: 'sw-ap-state' }, '当前项目暂无可预览的入稿章节')
              : h('div', { className: 'sw-ap-pages mode-' + effectiveLayout },
                pages.map((pg, idx) => {
                  const isLand = (pg.kind === 'cover' || pg.kind === 'body') && pg.orientation === 'landscape'
                  const isA3 = pg.kind === 'body' && pg.paperSize === 'A3'
                  const pgW = isA3 ? (isLand ? A4_W * 2 : A4_H) : (isLand ? A4_H : A4_W)
                  const pgH = isA3 ? (isLand ? A4_H : A4_W * 2) : (isLand ? A4_W : A4_H)
                  const sW = Math.round(pgW * zoom)
                  const sH = Math.round(pgH * zoom)

                  // 封面原地直编：严格保持当前缩放宽度 sW，绝不放大跳变
                  if (mountCoverEditor && coverDraft != null && pg.kind === 'cover') {
                    if (idx !== firstCoverIdx) return null
                    return h('div', {
                      key: 'pg-inline-cover-' + String(pg.pageNum),
                      className: 'sw-ap-inline-cover-slot',
                      style: { width: String(sW) + 'px' },
                      ref: (el: HTMLElement | null) => {
                        if (el != null) pageRefs.current.set(pg.pageNum, el)
                        else pageRefs.current.delete(pg.pageNum)
                      },
                      onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); setViewMode('edit'); setActiveDraftKey('__cover__') },
                      onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                      onContextMenu: (e: { stopPropagation(): void }) => e.stopPropagation(),
                      onKeyDown: (e: { ctrlKey: boolean; metaKey: boolean; altKey?: boolean; shiftKey?: boolean; key: string; code?: string; preventDefault(): void; stopPropagation?: () => void }) => {
                        if (isModKey(e) && !e.shiftKey && shortcutKeyOf(e) === 's') {
                          e.preventDefault()
                          e.stopPropagation?.()
                          activeEditorFlushRef.current?.()
                          flushPendingDraftSync()
                          requestSaveAllDrafts()
                        }
                      },
                    },
                      h('div', { className: 'sw-ap-inline-cover-inner', style: { width: String(sW) + 'px' } },
                        coverDraft.loading
                          ? h('div', { className: 'sw-ap-state', style: { margin: '24px auto' } }, '正在加载封面源文档…')
                          : h(CoverInteractivePreview, {
                            md: coverDraft.md,
                            onChange: (nextMd) => {
                              setActiveDraftKey('__cover__')
                              updateDraftMd('__cover__', nextMd)
                            },
                            previewLines: coverDraft.lines,
                            format: null,
                            formCatalog: coverDraft.formCatalog,
                            renderMode: coverDraft.renderMode,
                            fitMode: 'width',
                            toolbarPortalTarget: !reviewMode && viewMode === 'edit' && activeDraft?.kind === 'cover' ? ribbonSlotEl : null,
                            onEditTable: (block) => {
                              setActiveDraftKey('__cover__')
                              setDrafts((prev) => {
                                const c = prev.__cover__
                                return c?.kind === 'cover'
                                  ? { ...prev, __cover__: { ...c, tblEdit: { block, borderless: block.borderless, tableStyle: block.tableStyle } } }
                                  : prev
                              })
                            },
                          }),
                      ),
                    )
                  }

                  // 多节点原地直编：审阅修订/兜底整节挂入 hostNodeSet；常态单块直编仅替换命中的 1 个块，绝不整章合页拉长
                  let effectivePg: SimPage = pg
                  const hostNodeSet = new Set<string>()
                  const stripNodeSet = new Set<string>()
                  if (pg.kind === 'body' && mountedNodeIds.size > 0) {
                    for (const [nid, firstIdx] of firstPageIdxByNodeId.entries()) {
                      if (idx === firstIdx) hostNodeSet.add(nid)
                      else if (idx > firstIdx) stripNodeSet.add(nid)
                    }
                    if (stripNodeSet.size > 0) {
                      const hasStrip = pg.items.some((it) => it.sourceNodeId != null && stripNodeSet.has(it.sourceNodeId))
                      if (hasStrip) {
                        const remaining = pg.items.filter((it) => it.sourceNodeId == null || !stripNodeSet.has(it.sourceNodeId))
                        if (remaining.length === 0 && hostNodeSet.size === 0) return null
                        effectivePg = { ...pg, items: remaining }
                      }
                    }
                  }
                  let hostSingleBlock: ActiveEditBlockState | null = null
                  if (isSingleBlockActive && pg.kind === 'body' && activeBlockHostPageIdx >= 0 && activeEditBlock != null) {
                    if (idx === activeBlockHostPageIdx) {
                      hostSingleBlock = activeEditBlock
                    } else if (idx > activeBlockHostPageIdx && effectivePg.kind === 'body') {
                      const hasCont = effectivePg.items.some(
                        (it) => it.sourceNodeId === activeEditBlock.nodeId && it.kind !== 'emptyHint' && it.sourceBlockIdx === activeEditBlock.blockIdx,
                      )
                      if (hasCont) {
                        const remaining = effectivePg.items.filter(
                          (it) => !(it.sourceNodeId === activeEditBlock.nodeId && it.kind !== 'emptyHint' && it.sourceBlockIdx === activeEditBlock.blockIdx),
                        )
                        if (remaining.length === 0 && hostNodeSet.size === 0) return null
                        effectivePg = { ...effectivePg, items: remaining }
                      }
                    }
                  }

                  const isInlineNodeHost = hostNodeSet.size > 0 || hostSingleBlock != null
                  const vBuf = activeEditBlock != null ? 6 : (mountedNodeIds.size > 0 ? 6 : 3)
                  const shouldRender = isInlineNodeHost || idx <= 1 || (idx >= visRange.start - vBuf && idx <= visRange.end + vBuf)
                  const measuredInnerH = editingInnerHeights[pg.pageNum]
                  const editSlotH = isInlineNodeHost ? Math.max(sH, Math.ceil((measuredInnerH ?? pgH) * zoom)) : sH
                  const openFromPageMouseEvent = (e: MouseEvent): void => {
                    if (pg.kind === 'cover') {
                      void openInlineCover()
                      return
                    }
                    const rawTarget = e.target as HTMLElement | null
                    const target = rawTarget?.closest<HTMLElement>('[data-node-id]')
                    const nid = target?.getAttribute('data-node-id') ?? ''
                    if (nid !== '' && nid !== '__cover__' && target != null) {
                      const nodeSt = data?.nodeStates[nid]
                      if (nodeSt == null || !nodeSt.isText) {
                        setActiveStaticNodeId(nid)
                        return
                      }
                      const liveSel = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
                      if (liveSel !== '') return
                      setActiveStaticNodeId('')
                      const blockElHost = rawTarget?.closest<HTMLElement>('[data-block-idx]')
                      const rawBlockIdx = blockElHost != null && (target === blockElHost || target.contains(blockElHost))
                        ? blockElHost.getAttribute('data-block-idx')
                        : target.getAttribute('data-block-idx')
                      const parsedBlockIdx = rawBlockIdx != null && /^\d+$/.test(rawBlockIdx) ? Number(rawBlockIdx) : null
                      const clickedCell = rawTarget?.closest<HTMLElement>('td, th')
                      if (clickedCell != null) {
                        const cellText = (clickedCell.textContent ?? '').trim()
                        const tr = clickedCell.closest('tr')
                        const rowCells = tr != null ? Array.from(tr.querySelectorAll<HTMLElement>('td, th')) : []
                        const rowTexts = rowCells.map((c) => (c.textContent ?? '').trim())
                        const colIdx = Math.max(0, rowCells.indexOf(clickedCell))
                        const tbl = clickedCell.closest('table')
                        const allTrs = tbl != null ? Array.from(tbl.querySelectorAll('tr')) : []
                        const localRowIdx = tr != null ? Math.max(0, allTrs.indexOf(tr)) : 0
                        const firstTr = allTrs[0] ?? null
                        const headerTexts = firstTr != null
                          ? Array.from(firstTr.querySelectorAll<HTMLElement>('th, td')).map((c) => (c.textContent ?? '').trim())
                          : []
                        const tableHint: FocusTableHint = { cellText, rowTexts, colIdx, headerTexts }
                        const q = (cellText || rowTexts.find(Boolean) || '').slice(0, 40)
                        if (parsedBlockIdx != null && !(reviewMode && reviewDisplay === 'markup')) {
                          const sliceRowOffset = Number(target.getAttribute('data-tbl-row-offset') ?? '0') || 0
                          const origRowIdx = computeTableSliceRowIndex(localRowIdx, sliceRowOffset)
                          if (activateSingleBlock(nid, parsedBlockIdx, null, { r: origRowIdx, c: colIdx }, clickedCell, e.clientY)) return
                        }
                        void openInlineNode(nid, q, clickedCell, e.clientY, tableHint)
                      } else {
                        const blockEl = rawTarget?.closest<HTMLElement>('p, h1, h2, h3, h4, h5, h6, li, .sw-ap-p, .sw-ap-h, .sw-ap-cap, .sw-ap-emptysec')
                        const anchor = blockEl != null && (target === blockEl || target.contains(blockEl)) ? blockEl : target
                        const q = (anchor.textContent ?? '').trim().slice(0, 32)
                        if (parsedBlockIdx != null && !(reviewMode && reviewDisplay === 'markup')) {
                          const measureEl = anchor.classList.contains('sw-ap-h')
                            ? (anchor.querySelector<HTMLElement>(':scope > span:not(.sw-ap-h-num)') ?? anchor)
                            : anchor
                          const localOff = computeCaretOffsetFromPoint(measureEl, e.clientX, e.clientY)
                          const paraOff = Number(anchor.getAttribute('data-para-offset') ?? '0') || 0
                          const caretOffset = localOff != null ? localOff + paraOff : null
                          if (activateSingleBlock(nid, parsedBlockIdx, caretOffset, null, anchor, e.clientY)) return
                        }
                        void openInlineNode(nid, q, anchor, e.clientY, null)
                      }
                    } else if (activeEditBlock != null) {
                      exitActiveBlockEdit()
                    }
                  }
                  const prevPg = idx > 0 ? pages[idx - 1] : null
                  const showBodyGap = effectiveLayout === 'single' && pg.kind === 'body' && prevPg != null && prevPg.kind === 'body'
                  const isExplicitBreak = showBodyGap && (pg.breakKind === 'orientation' || pg.breakKind === 'pagebreak')
                  const pageGapEl = showBodyGap
                    ? (isExplicitBreak
                      ? h('div', {
                        key: 'pg-gap-' + String(pg.pageNum),
                        className: 'sw-ap-pagegap is-explicit' + (pg.breakKind === 'orientation' ? ' is-section' : ''),
                        style: { width: String(sW) + 'px' },
                        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                      },
                        h('div', { className: 'sw-ap-pagegap-pill' },
                          h('span', { className: 'sw-ap-pagegap-lbl' },
                            pg.breakKind === 'orientation'
                              ? (pg.orientation === 'landscape' ? '分节 · 下页横向 (A4 横)' : '分节 · 下页纵向 (A4 纵)')
                              : '分页符',
                          ),
                          pg.breakNodeId != null && pg.breakDirectiveOrdinal != null
                            ? h('button', {
                              type: 'button',
                              className: 'sw-ap-pagegap-btn',
                              onClick: () => {
                                const nextOri: 'landscape' | 'portrait' = pg.orientation === 'landscape' ? 'portrait' : 'landscape'
                                void modifyPageBreakDirective(pg.breakNodeId!, pg.breakDirectiveOrdinal!, nextOri)
                              },
                            }, pg.breakKind === 'orientation'
                              ? (pg.orientation === 'landscape' ? '切为纵向' : '切为横向')
                              : (pg.orientation === 'landscape' ? '下页切纵向' : '下页切横向'))
                            : null,
                          pg.breakNodeId != null && pg.breakDirectiveOrdinal != null
                            ? h('button', {
                              type: 'button',
                              className: 'sw-ap-pagegap-btn danger',
                              onClick: () => {
                                void modifyPageBreakDirective(pg.breakNodeId!, pg.breakDirectiveOrdinal!, 'delete')
                              },
                            }, pg.breakKind === 'orientation' ? '删除分节' : '删除')
                            : null,
                        ),
                      )
                      : (viewMode === 'edit'
                        ? h('div', {
                          key: 'pg-gap-' + String(pg.pageNum),
                          className: 'sw-ap-pagegap is-auto' + (touchedGapPage === pg.pageNum ? ' is-open' : ''),
                          style: { width: String(sW) + 'px' },
                          onClick: (e: { stopPropagation(): void }) => {
                            e.stopPropagation()
                            setTouchedGapPage((cur) => (cur === pg.pageNum ? null : pg.pageNum))
                          },
                        },
                          h('div', { className: 'sw-ap-pagegap-pill' },
                            h('button', {
                              type: 'button',
                              className: 'sw-ap-pagegap-btn',
                              onClick: (e: { stopPropagation(): void }) => {
                                e.stopPropagation()
                                const nextOri = pg.orientation === 'landscape' ? 'portrait' : 'landscape'
                                void insertPageGapDirective(
                                  pg,
                                  '<!-- orientation: ' + nextOri + ' -->',
                                  nextOri === 'landscape' ? '已将下页切换为横向 (A4 横)' : '已将下页切换为纵向 (A4 纵)',
                                )
                              },
                            }, pg.orientation === 'landscape' ? '⇄ 下页切纵向' : '⇄ 下页切横向'),
                            h('button', {
                              type: 'button',
                              className: 'sw-ap-pagegap-btn',
                              onClick: (e: { stopPropagation(): void }) => {
                                e.stopPropagation()
                                void insertPageGapDirective(pg, '<!-- pagebreak -->', '已在此页缝插入分页符')
                              },
                            }, '＋ 分页符'),
                          ),
                        )
                        : null))
                    : null

                  const slotEl = h('div', {
                    key: 'pg-' + String(pg.pageNum),
                    className: 'sw-ap-page-slot' + (isInlineNodeHost ? ' editing' : ''),
                    style: { width: String(sW) + 'px', height: String(editSlotH) + 'px' },
                    ref: (el: HTMLElement | null) => {
                      if (el != null) pageRefs.current.set(pg.pageNum, el)
                      else pageRefs.current.delete(pg.pageNum)
                    },
                  },
                    h('div', {
                      className: 'sw-ap-page' + (pg.kind === 'cover' ? ' cover-page' : '') + (isLand ? ' landscape' : '') + (isInlineNodeHost ? ' editing' : ''),
                      'data-edit-page': isInlineNodeHost ? String(pg.pageNum) : undefined,
                      ref: isInlineNodeHost
                        ? (el: HTMLDivElement | null) => {
                          const map = editingInnerElsRef.current
                          const prevEl = map.get(pg.pageNum)
                          if (el == null) {
                            if (prevEl != null) map.delete(pg.pageNum)
                          } else if (prevEl !== el) {
                            map.set(pg.pageNum, el)
                          }
                        }
                        : undefined,
                      style: isInlineNodeHost
                        ? {
                          width: String(pgW) + 'px',
                          minHeight: String(pgH) + 'px',
                          height: 'auto',
                          transform: 'scale(' + String(zoom) + ')',
                        }
                        : {
                          width: String(pgW) + 'px',
                          height: String(pgH) + 'px',
                          transform: 'scale(' + String(zoom) + ')',
                          ...(viewMode === 'edit' ? { cursor: 'default' } : {}),
                        },
                      onClick: viewMode === 'edit' ? openFromPageMouseEvent : undefined,
                      onDoubleClick: viewMode === 'edit' ? openFromPageMouseEvent : undefined,
                    },
                      shouldRender && data != null
                        ? renderPageContent(effectivePg, data.spec, hostNodeSet, curFindHit, hostSingleBlock)
                        : h('div', { className: 'sw-ap-placeholder' }, '第 ' + String(pg.pageNum) + ' 页'),
                    ),
                  )
                  return pageGapEl != null ? [pageGapEl, slotEl] : slotEl
                }),
              ),
        ),
      ),
      commentsOpen && commentsDrawerMode
        ? h('div', {
          className: 'sw-ap-cmt-mask',
          onClick: () => setCommentsOpen(false),
        })
        : null,
      commentsOpen
        ? h('aside', {
          className: 'sw-ap-comments' + (commentsDrawerMode ? ' is-drawer' : ''),
          'aria-label': '全局批注侧栏',
        },
          h('div', { className: 'sw-ap-cmt-h' },
            h('span', { className: 'sw-ap-cmt-ht' },
              '全局批注（未处理 ' + String(openCommentCount) + ' / 共 ' + String(projectComments.length) + '）'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              title: '关闭批注侧栏',
              'aria-label': '关闭批注侧栏',
              onClick: () => setCommentsOpen(false),
            }, '×'),
          ),
          h('div', { className: 'sw-ap-cmt-filters' },
            h('div', { className: 'sw-ap-cmt-seg', role: 'group', 'aria-label': '批注处理状态筛选' },
              (['open', 'closed', 'all'] as const).map((stKey) => h('button', {
                key: stKey,
                type: 'button',
                className: 'sw-ap-cmt-seg-b' + (cmtStatusFilter === stKey ? ' on' : ''),
                onClick: () => setCmtStatusFilter(stKey),
              }, stKey === 'open' ? '未处理' : stKey === 'closed' ? '已处理' : '全部')),
            ),
            h('div', { className: 'sw-ap-cmt-frow' },
              h('select', {
                className: 'sw-ap-cmt-sel',
                'aria-label': '批注来源筛选',
                value: cmtSourceFilter,
                onChange: (e: { target: { value: string } }) => setCmtSourceFilter(e.target.value as CommentSourceFilter),
              },
                h('option', { value: 'all' }, '全部来源'),
                h('option', { value: 'docx_comments' }, '导入批注'),
                h('option', { value: 'inline' }, '在线批注'),
                h('option', { value: 'revision' }, '意见修订'),
              ),
              h('input', {
                type: 'text',
                className: 'sw-ap-cmt-q',
                placeholder: '搜索批注/章节/作者…',
                value: cmtQuery,
                onInput: (e: { target: { value: string } }) => setCmtQuery(e.target.value),
              }),
            ),
          ),
          h('div', { className: 'sw-ap-cmt-list' },
            commentsLoading && projectComments.length === 0
              ? h('div', { className: 'sw-ap-cmt-empty' }, '正在加载批注…')
              : filteredProjectComments.length === 0
                ? h('div', { className: 'sw-ap-cmt-empty' }, projectComments.length === 0 ? '当前项目暂无批注（可右键正文或选中文字添加）' : '当前筛选条件下没有匹配批注')
                : filteredProjectComments.map((c) => {
                  const key = c.roundId + ':' + c.itemId
                  const isClosed = c.status === 'closed'
                  const isFocused = focusedCommentKey === key
                  const srcKey = commentSourceKey(c)
                  const srcLbl = commentSourceLabel(c)
                  const dt = formatCommentDate(c.commentedAt || c.createdAt)
                  const chap = commentChapterLabel(c)
                  const canLocate = c.unitIds.some((uid) => pageByNodeId.has(uid))
                  const isBusy = cmtBusyKey === key
                  return h('div', {
                    key,
                    ref: (el: HTMLElement | null) => {
                      if (el != null) cmtCardRefs.current.set(key, el)
                      else cmtCardRefs.current.delete(key)
                    },
                    className: 'sw-ap-cmt-card' + (isFocused ? ' focused' : '') + (isClosed ? ' closed' : ''),
                    onClick: () => { if (canLocate) locateCommentInCanvas(c); else setFocusedCommentKey(key) },
                  },
                    h('div', { className: 'sw-ap-cmt-card-chap', title: chap }, chap),
                    h('div', { className: 'sw-ap-cmt-card-meta' },
                      h('span', { className: 'sw-ucmt-src ' + srcKey }, srcLbl),
                      c.author !== '' ? h('span', { className: 'sw-ucmt-author' }, c.author) : null,
                      dt !== '' ? h('span', { className: 'sw-ucmt-date' }, dt) : null,
                      isClosed ? h('span', { className: 'sw-ucmt-st done' }, '已处理') : null,
                    ),
                    c.anchorQuote !== ''
                      ? h('div', { className: 'sw-ap-cmt-card-quote', title: c.anchorQuote }, c.anchorQuote)
                      : null,
                    h('div', { className: 'sw-ap-cmt-card-txt' }, c.text),
                    h('div', {
                      className: 'sw-ap-cmt-card-acts',
                      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                    },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: !canLocate,
                        title: canLocate ? '平滑滚动并高亮对应章节/原文' : '该批注未绑定到预览正文节点',
                        onClick: () => locateCommentInCanvas(c),
                      }, '定位原文'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: isBusy,
                        onClick: () => { void toggleProjectCommentStatus(c) },
                      }, isClosed ? '重开' : '标为已处理'),
                      cmtDelConfirmKey === key
                        ? [
                          h('button', {
                            key: 'ok',
                            type: 'button',
                            className: 'sw-mini danger',
                            disabled: isBusy,
                            onClick: () => { void deleteProjectCommentItem(c) },
                          }, isBusy ? '删除中…' : '确认删'),
                          h('button', {
                            key: 'no',
                            type: 'button',
                            className: 'sw-mini',
                            disabled: isBusy,
                            onClick: () => setCmtDelConfirmKey(''),
                          }, '取消'),
                        ]
                        : h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: isBusy,
                          onClick: () => setCmtDelConfirmKey(key),
                        }, '删除'),
                    ),
                  )
                }),
          ),
        )
        : null,
    ),
    ),
    // 就地直编表格编辑弹窗（正文 / 封面）
    activeDraft?.kind === 'node' && (activeDraft.tblEdit != null || activeDraft.insertTableTarget != null)
      ? h(MdTableModal, {
        initial: activeDraft.tblEdit != null ? activeDraft.tblEdit.table : createEmptyMdTable(3, 3),
        isEdit: activeDraft.tblEdit != null,
        onClose: () => {
          const k = activeDraft.key
          setDrafts((prev) => {
            const c = prev[k]
            return c?.kind === 'node' ? { ...prev, [k]: { ...c, tblEdit: null, insertTableTarget: null } } : prev
          })
        },
        onApply: (nextTbl) => {
          const mdStr = serializeMdTable(nextTbl)
          const k = activeDraft.key
          const latest = draftsRef.current[k]
          if (latest?.kind === 'node') {
            const nextMd = latest.tblEdit != null
              ? latest.md.slice(0, latest.tblEdit.range.start) + mdStr + latest.md.slice(latest.tblEdit.range.end)
              : insertBlockAfter(latest.md, latest.insertTableTarget?.block ?? null, mdStr)
            updateDraftMd(k, nextMd)
          }
          setDrafts((prev) => {
            const c = prev[k]
            return c?.kind === 'node' ? { ...prev, [k]: { ...c, tblEdit: null, insertTableTarget: null } } : prev
          })
        },
      })
      : null,
    activeDraft?.kind === 'cover' && activeDraft.tblEdit != null
      ? h(MdTableModal, {
        initial: {
          headers: activeDraft.tblEdit.block.headers,
          aligns: activeDraft.tblEdit.block.aligns,
          rows: activeDraft.tblEdit.block.rows,
        },
        isEdit: true,
        borderless: activeDraft.tblEdit.borderless,
        onBorderlessChange: (v) => setDrafts((prev) => {
          const c = prev.__cover__
          return c?.kind === 'cover' && c.tblEdit != null ? { ...prev, __cover__: { ...c, tblEdit: { ...c.tblEdit, borderless: v } } } : prev
        }),
        tableStyle: activeDraft.tblEdit.tableStyle,
        onTableStyleChange: (v) => setDrafts((prev) => {
          const c = prev.__cover__
          return c?.kind === 'cover' && c.tblEdit != null ? { ...prev, __cover__: { ...c, tblEdit: { ...c.tblEdit, tableStyle: v, borderless: v === 'borderless' } } } : prev
        }),
        applyLabel: '应用到封面',
        onClose: () => setDrafts((prev) => {
          const c = prev.__cover__
          return c?.kind === 'cover' ? { ...prev, __cover__: { ...c, tblEdit: null } } : prev
        }),
        onApply: (nextTbl) => {
          const te = activeDraft.tblEdit!
          const updated = serializeCoverBlock({
            ...te.block,
            borderless: te.borderless,
            tableStyle: te.tableStyle,
            headers: nextTbl.headers,
            aligns: nextTbl.aligns,
            rows: nextTbl.rows,
          })
          const nextMd = replaceCoverBlockSlice(activeDraft.md, te.block, updated)
          updateDraftMd('__cover__', nextMd)
          setDrafts((prev) => {
            const c = prev.__cover__
            return c?.kind === 'cover' ? { ...prev, __cover__: { ...c, tblEdit: null } } : prev
          })
        },
      })
      : null,
    // 内置 SVG 架构图编辑器弹窗（保存新版本后自动刷新图片缓存与节点版本状态）
    svgEditTarget != null
      ? h(SvgEditorModal, {
        key: 'ap-svg-editor-' + svgEditTarget.rel,
        dir: props.dir,
        rel: svgEditTarget.rel,
        nodeId: svgEditTarget.nodeId,
        rev: mediaRev,
        toast: props.toast,
        onSaved: () => {
          setMediaRev((x) => x + 1)
          void loadPreview(true)
          props.onRefresh()
        },
        onClose: () => setSvgEditTarget(null),
      })
      : null,
    // 右键上下文菜单
    ctxMenu != null
      ? (() => {
        const pos = clampCtxMenuPos(ctxMenu.x, ctxMenu.y, 200, 240)
        return h('div', {
          ref: ctxMenuRef,
          className: 'sw-ap-ctx',
          role: 'menu',
          style: { left: String(pos.left) + 'px', top: String(pos.top) + 'px' },
        },
        ctxMenu.selectedText !== ''
          ? h('button', {
            type: 'button',
            className: 'sw-ap-ctx-item',
            onClick: () => { copySelection(ctxMenu.selectedText); setCtxMenu(null) },
          }, '📋 复制选中文字')
          : null,
        ctxMenu.nodeId === '__cover__'
          ? h('button', {
            type: 'button',
            className: 'sw-ap-ctx-item',
            onClick: () => { setCtxMenu(null); setEditCoverOpen(true) },
          }, '✎ 编辑封面')
          : h('div', null,
            ctxMenu.fromToolbarMore !== true && ctxNode != null && ctxNode.isText && (ctxMenu.selectedText !== '' || ctxMenu.blockText !== '')
              ? h('button', {
                type: 'button',
                className: 'sw-ap-ctx-item',
                onClick: () => {
                  const resolved = resolvePolishTargetText(ctxMenu.selectedText, lastSelectionRef.current, ctxMenu.nodeId, ctxMenu.blockText)
                  const { x, y, nodeId } = ctxMenu
                  setCtxMenu(null)
                  openPolishPanel(x, y, nodeId, resolved.text, resolved.isPartial)
                },
              }, '✨ AI 润色…')
              : null,
            ctxMenu.fromToolbarMore !== true
              ? h('button', {
                type: 'button',
                className: 'sw-ap-ctx-item',
                onClick: () => {
                  const quote = ctxMenu.selectedText !== '' ? ctxMenu.selectedText : ctxMenu.blockText
                  const { x, y, nodeId } = ctxMenu
                  const secTitle = ctxNode != null
                    ? ((ctxNode.headingNum !== '' ? ctxNode.headingNum + ' ' : '') + ctxNode.title)
                    : ''
                  setCtxMenu(null)
                  setCommentPanel({ x, y, selectedText: quote, nodeId, sectionTitle: secTitle })
                },
              }, '💬 添加批注')
              : null,
            ctxNode != null && ctxNode.isText
              ? (() => {
                const isLand = ctxMenu.pageOrientation === 'landscape'
                const targetOri = isLand ? 'portrait' : 'landscape'
                const restoreOri = isLand ? 'landscape' : 'portrait'
                const hasSel = ctxMenu.selectedText.trim() !== ''
                const { nodeId, selectedText, blockText } = ctxMenu
                return [
                  ctxMenu.fromToolbarMore !== true || ctxMenu.selectedText !== ''
                    ? h('div', { key: 'sep-ap-sec', className: 'sw-ctxsep', role: 'separator' })
                    : null,
                  hasSel
                    ? h('button', {
                      key: 'ap-wrap-sel',
                      type: 'button',
                      className: 'sw-ap-ctx-item',
                      onClick: () => {
                        setCtxMenu(null)
                        void applyStaticCtxDirective(nodeId, selectedText, blockText, '<!-- pagebreak -->', '<!-- pagebreak -->', '已将选中内容单独一页')
                      },
                    }, '✂ 将选中内容单独一页')
                    : h('button', {
                      key: 'ap-pb',
                      type: 'button',
                      className: 'sw-ap-ctx-item',
                      onClick: () => {
                        setCtxMenu(null)
                        void applyStaticCtxDirective(nodeId, '', blockText, '<!-- pagebreak -->', undefined, '已插入分页符')
                      },
                    }, '⤓ 插入分页符'),
                  !hasSel
                    ? h('button', {
                      key: 'ap-wrap-blk',
                      type: 'button',
                      className: 'sw-ap-ctx-item',
                      onClick: () => {
                        setCtxMenu(null)
                        void applyStaticCtxDirective(nodeId, '', blockText, '<!-- pagebreak -->', '<!-- pagebreak -->', '已将本块单独一页')
                      },
                    }, '✂ 将本块单独一页')
                    : null,
                  h('button', {
                    key: 'ap-ori',
                    type: 'button',
                    className: 'sw-ap-ctx-item',
                    onClick: () => {
                      setCtxMenu(null)
                      void applyStaticCtxDirective(
                        nodeId,
                        selectedText,
                        blockText,
                        '<!-- orientation: ' + targetOri + ' -->',
                        '<!-- orientation: ' + restoreOri + ' -->',
                        hasSel
                          ? (isLand ? '已将选中内容设为独立纵向页' : '已将选中内容设为独立横向页')
                          : (isLand ? '已设为独立纵向页' : '已设为独立横向页'),
                      )
                    },
                  }, hasSel
                    ? (isLand ? '⇄ 选中内容单独纵向页' : '⇄ 选中内容单独横向页')
                    : (isLand ? '⇄ 本块单独纵向页' : '⇄ 本块单独横向页')),
                  h('div', { key: 'sep-ap-sec2', className: 'sw-ctxsep', role: 'separator' }),
                ]
              })()
              : null,
            ctxNode != null && ctxNode.isText
              ? h('button', {
                type: 'button',
                className: 'sw-ap-ctx-item',
                onClick: () => {
                  const q = ctxMenu.selectedText
                  const nid = ctxMenu.nodeId
                  setCtxMenu(null)
                  setEditNode({ nodeId: nid, title: ctxNode.title, headingNum: ctxNode.headingNum, query: q, hasOutput: ctxNode.hasOutput })
                },
              }, '✎ 编辑本节内容')
              : null,
            ctxCanConfirm
              ? h('button', {
                type: 'button',
                className: 'sw-ap-ctx-item',
                disabled: signingId !== '',
                onClick: () => {
                  const nid = ctxMenu.nodeId
                  setCtxMenu(null)
                  void signNodeInPlace(nid)
                },
              }, '✓ 确认本节')
              : null,
            h('button', {
              type: 'button',
              className: 'sw-ap-ctx-item',
              onClick: () => {
                const nid = ctxMenu.nodeId
                setCtxMenu(null)
                props.onJumpToNode(nid)
              },
            }, '↗ 跳转到对应节点'),
          ),
        )
      })()
      : null,
    // 视口底部选区快捷操作胶囊（移动端/长节选中局部文字一键润色与批注，避开系统原生复制气泡与软键盘）
    selBar != null && polishPanel == null && ctxMenu == null && commentPanel == null
      ? (() => {
        const st = data?.nodeStates[selBar.nodeId]
        const cleanSel = selBar.text.trim()
        if (st == null || !st.isText || cleanSel === '') return null
        const secTitle = (st.headingNum !== '' ? st.headingNum + ' ' : '') + st.title
        return h('div', {
          className: 'sw-sel-fab',
          role: 'toolbar',
          'aria-label': '选区快捷操作',
          style: kbBottomOffset > 0 ? { bottom: String(kbBottomOffset + 10) + 'px' } : undefined,
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        },
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            onMouseDown: (e: { preventDefault(): void }) => {
              e.preventDefault()
              snapshotSelectionForNode(selBar.nodeId)
            },
            onTouchStart: () => {
              snapshotSelectionForNode(selBar.nodeId)
            },
            onPointerDown: (e: { preventDefault(): void }) => {
              snapshotSelectionForNode(selBar.nodeId)
              e.preventDefault()
            },
            onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null }) => {
              e.stopPropagation()
              const live = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
              const resolved = resolvePolishTargetText(
                live !== '' ? live : cleanSel,
                lastSelectionRef.current,
                selBar.nodeId,
                cleanSel,
              )
              const r = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect?.()
              openPolishPanel(
                r != null ? Math.round(r.left) : 120,
                r != null ? Math.max(48, Math.round(r.top - 280)) : 120,
                selBar.nodeId,
                resolved.text,
                true,
              )
            },
          }, '✨ AI 润色'),
          props.dir !== ''
            ? h('button', {
              type: 'button',
              className: 'sw-btn',
              onMouseDown: (e: { preventDefault(): void }) => {
                e.preventDefault()
                snapshotSelectionForNode(selBar.nodeId)
              },
              onTouchStart: () => {
                snapshotSelectionForNode(selBar.nodeId)
              },
              onPointerDown: (e: { preventDefault(): void }) => {
                snapshotSelectionForNode(selBar.nodeId)
                e.preventDefault()
              },
              onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null }) => {
                e.stopPropagation()
                const live = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
                const resolved = resolvePolishTargetText(
                  live !== '' ? live : cleanSel,
                  lastSelectionRef.current,
                  selBar.nodeId,
                  cleanSel,
                )
                const r = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect?.()
                const pos = clampCtxMenuPos(
                  r != null ? Math.round(r.left) : 120,
                  r != null ? Math.max(48, Math.round(r.top - 260)) : 120,
                  420,
                  260,
                )
                clearSelectionTracking()
                setCommentPanel({ x: pos.left, y: pos.top, selectedText: resolved.text, nodeId: selBar.nodeId, sectionTitle: secTitle })
              },
            }, '💬 批注')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-btn sw-sel-fab-x',
            'aria-label': '关闭选区快捷条',
            title: '关闭',
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              clearSelectionTracking()
            },
          }, '×'),
        )
      })()
      : null,
    // 右键 AI 润色统一浮窗（共用 PolishPopover）
    polishPanel != null
      ? h(PolishPopover, {
        x: polishPanel.x,
        y: polishPanel.y,
        selectedText: polishPanel.selectedText,
        scopeLabel: polishPanel.isPartial === true ? '局部选中' : '整节',
        dialog: props.dir,
        toast: props.toast,
        onBusyChange: setPolishBusy,
        onClose: () => { setPolishPanel(null); setPolishBusy(false); clearSelectionTracking() },
        onApply: (text) => applyPolishResult(text),
      })
      : null,
    // 右键添加批注浮窗（提交至意见修订中心）
    commentPanel != null
      ? h(CommentPopover, {
        x: commentPanel.x,
        y: commentPanel.y,
        dialog: props.dir,
        selectedText: commentPanel.selectedText,
        nodeId: commentPanel.nodeId,
        sectionTitle: commentPanel.sectionTitle,
        toast: props.toast,
        onAdded: () => {
          void loadProjectComments(true)
          props.onRevisionChanged?.()
        },
        onClose: () => setCommentPanel(null),
      })
      : null,
    // 页脚就地编辑轻浮层（页眉已改为极简行内改字，开关/字号/对齐/下划线归口样式管理）
    hfEdit != null
      ? h('div', {
        className: 'sw-ap-hf-pop',
        style: {
          left: String(Math.max(12, Math.min(hfEdit.x - 160, (typeof window !== 'undefined' ? window.innerWidth : 1280) - 460))) + 'px',
          top: String(Math.max(54, Math.min(hfEdit.y + 12, (typeof window !== 'undefined' ? window.innerHeight : 800) - 240))) + 'px',
        },
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontWeight: 650 } },
          h('span', null, '编辑项目页脚（写入 _源/格式.json）'),
          h('button', { type: 'button', className: 'sw-mini', onClick: () => setHfEdit(null) }, '×'),
        ),
        h('input', {
          key: 'ft',
          type: 'text',
          className: 'sw-input',
          placeholder: '页脚前缀文字（可选，如「第 」或项目简称）',
          value: hfEdit.text,
          onInput: (e: { target: { value: string } }) => setHfEdit((c) => (c != null ? { ...c, text: e.target.value } : c)),
        }),
        h('div', { key: 'fo', style: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' } },
          h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
            h('input', {
              type: 'checkbox',
              checked: hfEdit.pageNumber,
              onChange: (e: { target: { checked: boolean } }) => setHfEdit((c) => (c != null ? { ...c, pageNumber: e.target.checked } : c)),
            }),
            '显示页码',
          ),
          h('div', { className: 'sw-edseg' },
            (['left', 'center', 'right'] as const).map((al) => h('button', {
              key: al,
              type: 'button',
              className: 'sw-edseg-b' + (hfEdit.align === al ? ' on' : ''),
              onClick: () => setHfEdit((c) => (c != null ? { ...c, align: al } : c)),
            }, al === 'left' ? '左' : al === 'center' ? '中' : '右')),
          ),
        ),
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '6px' } },
          h('button', { type: 'button', className: 'sw-btn', disabled: hfSaving, onClick: () => setHfEdit(null) }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: hfSaving,
            onClick: () => {
              if (hfEdit == null || hfSaving) return
              setHfSaving(true)
              const payload = { dialog: props.dir, footer: { text: hfEdit.text, pageNumber: hfEdit.pageNumber, align: hfEdit.align } }
              void apiPost<{ ok?: boolean; effectiveFormat?: DocFormatRecord; error?: string }>(API + '/assemble/format', payload)
                .then((j) => {
                  if (j.ok === true && j.effectiveFormat != null) {
                    setDocFormat(j.effectiveFormat)
                    notifyFormatChanged(props.dir)
                    setHfEdit(null)
                    props.toast('已更新本项目页脚并同步所有纸页')
                  } else {
                    props.toast('保存失败：' + String(j.error ?? '未知错误'))
                  }
                })
                .catch((e: unknown) => props.toast('保存失败：' + (e instanceof Error ? e.message : String(e))))
                .finally(() => setHfSaving(false))
            },
          }, hfSaving ? '保存中…' : '确认应用'),
        ),
      )
      : null,
    // 预览上层就地编辑节点内容弹窗
    editNode != null
      ? h(ArtifactEditModal, {
        dir: props.dir,
        nodeId: editNode.nodeId,
        title: '编辑本节内容 · ' + (editNode.headingNum !== '' ? editNode.headingNum + ' ' : '') + editNode.title,
        autoLoad: editNode.hasOutput !== false,
        initialText: editNode.hasOutput === false ? '' : undefined,
        defaultView: 'edit',
        initialQuery: editNode.query,
        variant: 'preview',
        saveLabel: '保存并刷新预览',
        footerHint: 'Ctrl+S 保存为新版本并原地刷新全文预览',
        savedToastText: (j) => (j.unchanged === true ? '内容未变化，未新建版本' : '已保存为 v' + String(j.n) + '（已原地刷新预览）'),
        mediaRev,
        onMediaRevChange: () => {
          setMediaRev((x) => x + 1)
          props.onRefresh()
        },
        toast: props.toast,
        onSaved: () => {
          setEditNode(null)
          void loadPreview(true)
          props.onRefresh()
        },
        onClose: () => setEditNode(null),
      })
      : null,
    // 预览上层就地编辑项目封面弹窗（统一复用 ProjectCoverModal）
    editCoverOpen
      ? h(ProjectCoverModal, {
        dir: props.dir,
        toast: props.toast,
        onSaved: () => {
          void loadPreview(true)
          props.onRefresh()
        },
        onClose: () => setEditCoverOpen(false),
      })
      : null,
    // 未保存改动关闭确认弹窗（替代浏览器原生 window.confirm）
    closeGuardOpen
      ? h('div', {
        className: 'sw-vnote-mask',
        onClick: (e: { target: unknown; currentTarget: unknown; stopPropagation?: () => void }) => {
          e.stopPropagation?.()
          if (e.target === e.currentTarget && !savingAll) setCloseGuardOpen(false)
        },
      },
        h('div', {
          className: 'sw-vnote-box',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '存在未保存修改',
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('div', { className: 'sw-vnote-hd' },
            h('div', { className: 'sw-vnote-hd-main' },
              h('div', { className: 'sw-vnote-title' }, '存在未保存的修改'),
              h('div', { className: 'sw-vnote-sub' }, '当前还有 ' + String(Math.max(1, dirtyCount)) + ' 处未保存改动，关闭前请选择处理方式。'),
            ),
            h('button', {
              type: 'button',
              className: 'sw-x',
              disabled: savingAll,
              title: '继续编辑（Esc）',
              onClick: () => setCloseGuardOpen(false),
            }, '×'),
          ),
          h('div', { className: 'sw-vnote-ft' },
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: savingAll,
              onClick: () => {
                setCloseGuardOpen(false)
                discardAllDrafts()
                props.onClose()
              },
            }, '放弃修改'),
            h('span', { className: 'sw-grow' }),
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: savingAll,
              onClick: () => setCloseGuardOpen(false),
            }, '继续编辑'),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: savingAll,
              onClick: () => { requestSaveAllDrafts({ closeAfter: true }) },
            }, savingAll ? '保存中…' : '保存并关闭'),
          ),
        ),
      )
      : null,
    // 全部替换确认弹窗
    findReplaceConfirm != null
      ? h(ConfirmDialog, {
        title: '确认全部替换',
        sub: '将在 ' + String(findReplaceConfirm.nodeCount) + ' 个章节中替换全部匹配的 ‘' + findReplaceConfirm.query + '’ → ‘' + findReplaceConfirm.replacement + '’。将写入草稿池预览，可随时 Ctrl+Z 撤回，点击顶部「保存修改」后落盘，是否继续？',
        busy: findReplaceBusy,
        confirmLabel: findReplaceBusy ? '替换中…' : '确认替换',
        onCancel: () => { if (!findReplaceBusy) setFindReplaceConfirm(null) },
        onConfirm: () => {
          void executePreviewReplace(findReplaceConfirm.unitIds, findReplaceConfirm.query, findReplaceConfirm.replacement, '全部替换')
        },
      })
      : null,
    // 统一版本备注确认弹窗（仅在包含正文节点变动时弹出，仅改封面直接保存）
    saveNoteModal != null
      ? h(VersionNoteModal, {
        title: '保存修改',
        sub: '本次修改：' + saveNoteModal.sub,
        busy: savingAll,
        onCancel: () => { if (!savingAll) setSaveNoteModal(null) },
        onConfirm: (note: string) => {
          const closeAfter = saveNoteModal.closeAfter
          void executeSaveAllDrafts(note).then((ok) => {
            if (ok) {
              setSaveNoteModal(null)
              if (closeAfter) props.onClose()
            }
          })
        },
      })
      : null,
  )
}
