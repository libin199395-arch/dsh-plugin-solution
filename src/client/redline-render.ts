/**
 * 版本对比视图（`RedlineView`）独立渲染模块。
 *
 * 与全局文档排版引擎对齐：
 *  - 真 `<table>` 合并单元格渲染（`colSpan`/`rowSpan`、底纹+对比度前景色、框线预设、列宽与宽表横向滚动联动）；
 *  - 分页符 / 页面方向（含纸幅）语义分隔胶囊条；
 *  - AI 段落轻量角标与脱壳正文逐字红/蓝对比；
 *  - 100% 保留逐字红/蓝差异高亮、格式变更标签、「上一处/下一处」精准定位（含单元格定位）、「只看变化段落」折叠、双图对比与直接编辑归档。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type { RichDiffRun } from './redline.js'
import {
  blockKindLabel,
  diffLineKindClass,
  prepareRedlineDiff,
  type ParsedDiffLine,
  type RedlineAiBadge,
  type RedlineTableRenderCell,
  type RedlineTableSideRender,
} from './redline-table-logic.js'
import { contentMediaUrl } from './mdview.js'
import { cssFontFamily, parseInlineRichRuns } from './doc-render.js'
import { ArtifactEditModal } from './artifact-edit.js'
import { UiSelectMenu } from './ui-select-menu.js'
import { AlertBanner, RotatedImage, UiIcon } from './ui-shared.js'
import { VersionDiffModalHeader } from './version-diff-header.js'
import { hasAdjacentFigureCaption } from './version-media-logic.js'
import type { ImageComparePair } from './version-svg-preview.js'
import type { DocFormatRecord } from '../formatlib.js'
import { contrastTextColorForBg, type CellBorderValue, type TableCellBorders } from '../tablemerge.js'

export {
  blockKindLabel,
  diffLineKindClass,
  parseDiffLine,
  parseRedlineUnits,
  prepareRedlineDiff,
  type ParsedDiffLine,
  type PreparedDiffItem,
  type PreparedRedlineResult,
  type RedlineAiBadge,
  type RedlineDocUnit,
  type RedlineTableRenderCell,
  type RedlineTableRenderRow,
  type RedlineTableSideRender,
  type RedlineTableUnit,
} from './redline-table-logic.js'

export interface RedlineVersionOption {
  n: number
  label: string
}

export interface RedlineViewProps {
  left: string
  right: string
  leftLabel?: string
  rightLabel?: string
  /** 可选：当前节点全部版本选项，传入后在左右列头自动渲染版本下拉与 ⇄ 互换按钮 */
  versionOptions?: ReadonlyArray<RedlineVersionOption>
  leftVersion?: number
  rightVersion?: number
  onChangeLeft?: (n: number) => void
  onChangeRight?: (n: number) => void
  onSwap?: () => void
  compareBusy?: boolean
  /** 当前项目生效格式（缺省且传了 dir 时自动按项目加载） */
  docFormat?: DocFormatRecord | null
  /** 项目目录（加载生效格式 / 渲染图片 / 直接编辑保存用） */
  dir?: string
  /** 节点 ID（与 canEditRight 配合用于呼出全站统一 ArtifactEditModal 编辑并归档新版本） */
  nodeId?: string
  /** 可选：节点标题（供 ArtifactEditModal 标题与副标题展示） */
  nodeTitle?: string
  /** 可选：节点真实章节编号（供 ArtifactEditModal 计算图/表真实编号） */
  chapterNum?: string
  /** 是否允许在顶栏开启「编辑」（仅当右侧为当前最新版本且非文件/表单节点时传入 true） */
  canEditRight?: boolean
  /** 可选：右侧当前最新版本的磁盘基线 SHA-1（供编辑弹窗做乐观锁防覆盖） */
  rightSha1?: string
  toast?: (s: string) => void
  /** 点击顶栏「编辑」打开正文编辑弹窗时的回调 */
  onStartEdit?: () => void
  /** 右侧直接编辑保存成功后的回调 */
  onRightSaved?: (res: { text: string; n?: number; unchanged?: boolean }) => void
  /** 右侧内嵌 SVG 编辑保存成功后的回调（用于刷新节点版本号与版本列表） */
  onMediaSaved?: () => void
  /** 右侧未保存编辑状态变化回调（向上同步 editingRight && dirty） */
  onDirtyChange?: (dirty: boolean) => void
  /** 命令式防呆拦截句柄：供外层弹窗的遮罩点击 / Esc / 版本切换统一走未保存确认 */
  guardRef?: { current: { requestClose: () => void; requestSwitch: (run: () => void) => void; isDirty: () => boolean } | null }
  /** 紧凑单行弹窗标题栏：传入后将标题、差异统计与操作按钮合一，省去独立顶栏 */
  modalHeader?: { title: unknown; sub?: unknown; onClose: () => void; fullscreen?: boolean; onToggleFullscreen?: () => void; extraAction?: unknown }
  /** 嵌入左列列头的自定义控件（如版本选择下拉 + 互换按钮） */
  leftHeadExtra?: unknown
  /** 嵌入右列列头的自定义控件（如版本选择下拉） */
  rightHeadExtra?: unknown
  /** 可选：左右列历史版本图片 URL 解析器与指纹表（章节对比时按左右快照渲染并识别同路径图面变更） */
  leftResolveImageSrc?: (rel: string) => string
  rightResolveImageSrc?: (rel: string) => string
  leftMediaSha1Map?: ReadonlyMap<string, string>
  rightMediaSha1Map?: ReadonlyMap<string, string>
  /** 可选：点击对比弹窗内的图像时放大预览原图 */
  onPreviewImage?: (src: string) => void
  /** 可选：点击左右配对图片任一侧时弹出全屏双图同步对比灯箱 */
  onCompareImagePair?: (pair: ImageComparePair) => void
  /** 可选：对比顶部轻提示（如已自动切换为 AI 修订版 → 最新生效版） */
  compareNotice?: string
  /** 可选：历史旧版缺少插图快照时的温和诚实提示 */
  mediaNotice?: string
}

export function renderRichDiffRuns(runs: RichDiffRun[], keyPrefix: string): unknown {
  if (runs.length === 0) return ''
  return runs.map((r, i) => {
    const k = keyPrefix + '-' + String(i)
    let node: unknown = r.text
    if (r.strike === true) node = h('s', { key: k + 's' }, node)
    if (r.underline === true) node = h('u', { key: k + 'u' }, node)
    if (r.italic === true) node = h('em', { key: k + 'i' }, node)
    if (r.bold === true) node = h('strong', { key: k + 'b' }, node)
    if (r.color != null && r.color !== '' && (r.diff === 'same' || r.diff === 'fmt')) {
      node = h('span', { key: k + 'c', style: { color: r.color } }, node)
    }
    if (r.diff === 'del') return h('span', { className: 'sw-rl-delto', key: k }, node)
    if (r.diff === 'ins') return h('span', { className: 'sw-rl-insto', key: k }, node)
    if (r.diff === 'fmt') return h('span', { className: 'sw-rl-fmt', key: k, title: r.fmtDesc ?? '格式变更' }, node)
    return h('span', { key: k }, node)
  })
}

function renderAiBadgeNode(badge: RedlineAiBadge | undefined, key: string): unknown {
  if (badge == null) return null
  const label = badge.aiKey !== '' ? ('AI 段落 · ' + badge.aiKey) : 'AI 段落'
  return h('div', { className: 'sw-rl-ai-bar', key },
    h('span', {
      className: 'sw-rl-ai-badge',
      title: badge.prompt != null && badge.prompt !== '' ? ('写作要求：' + badge.prompt) : label,
    }, label),
  )
}

function renderDirectiveNode(
  parsed: Extract<ParsedDiffLine, { kind: 'directive' }>,
  tone: 'same' | 'del' | 'ins' | 'rep-l' | 'rep-r',
  key: string,
): unknown {
  return h('div', {
    className: 'sw-rl-directive is-' + tone + ' is-' + parsed.directiveKind,
    key,
  },
    h('span', { className: 'sw-rl-directive-line', 'aria-hidden': 'true' }),
    h('span', { className: 'sw-rl-directive-pill' }, parsed.label),
    h('span', { className: 'sw-rl-directive-line', 'aria-hidden': 'true' }),
  )
}

function cellBorderCssValue(v: CellBorderValue): string {
  if (v === 'none') return 'none'
  if (v === 'double') return '3px double var(--sw-rl-tbl-strong, currentColor)'
  return '1px solid var(--sw-rl-tbl-border, var(--sw-line))'
}

function resolveCellInlineBorders(borders: TableCellBorders | undefined): Record<string, string> {
  if (borders == null) return {}
  const out: Record<string, string> = {}
  if (borders.top != null) out.borderTop = cellBorderCssValue(borders.top)
  if (borders.right != null) out.borderRight = cellBorderCssValue(borders.right)
  if (borders.bottom != null) out.borderBottom = cellBorderCssValue(borders.bottom)
  if (borders.left != null) out.borderLeft = cellBorderCssValue(borders.left)
  return out
}

function tableStyleClassName(style: string | undefined): string {
  if (style === 'threeLine') return 'is-threeline'
  if (style === 'borderless') return 'is-borderless'
  if (style === 'doubleOuter') return 'is-doubleouter'
  return 'is-grid'
}

function renderTableCellNode(
  cell: RedlineTableRenderCell,
  side: 'left' | 'right',
  tableSide: RedlineTableSideRender,
  tablePreset: string | undefined,
  activeDiffIdx: number,
  keyPrefix: string,
): unknown {
  const useTh = cell.isHeader && tablePreset !== 'borderless'
  const tag = useTh ? 'th' : 'td'
  const colAlign = !cell.isHeader ? tableSide.colAligns?.[cell.col] : undefined
  const effAlign = cell.align ?? colAlign ?? (cell.isHeader ? 'center' : undefined)
  const isNoFill = cell.shading === 'none'
  const hasExplicitShading = !isNoFill && cell.shading != null && cell.shading !== ''
  const bgHex = hasExplicitShading
    ? (/^[0-9a-fA-F]{6}$/.test(cell.shading!) ? '#' + cell.shading! : cell.shading!)
    : undefined
  const fgColor = bgHex != null ? contrastTextColorForBg(bgHex) : undefined

  const clsParts = ['sw-rl-td']
  if (cell.cellDiff === 'del') clsParts.push('is-del')
  else if (cell.cellDiff === 'ins') clsParts.push('is-ins')
  else if (cell.cellDiff === 'changed') clsParts.push(side === 'left' ? 'is-chg-l' : 'is-chg-r')
  else if (cell.cellDiff === 'fmt') clsParts.push('is-fmt')
  if (hasExplicitShading) clsParts.push('has-shading')
  if (cell.diffIdx != null && cell.diffIdx === activeDiffIdx) clsParts.push('is-jump-active')

  const style: Record<string, string | number> = {
    verticalAlign: cell.vAlign === 'top' ? 'top' : cell.vAlign === 'bottom' ? 'bottom' : 'middle',
    ...resolveCellInlineBorders(cell.borders),
  }
  if (effAlign != null) style.textAlign = effAlign
  if (cell.font != null && cell.font !== '') style.fontFamily = cssFontFamily(cell.font)
  if (cell.fontSize != null && Number.isFinite(cell.fontSize)) style.fontSize = String(cell.fontSize) + 'pt'
  if (isNoFill) style.backgroundColor = 'transparent'
  else if (bgHex != null) {
    style.backgroundColor = bgHex
    if (fgColor != null) style.color = fgColor
  }

  const attrs: Record<string, unknown> = {
    key: keyPrefix + '-c' + String(cell.col),
    className: clsParts.join(' '),
    style,
  }
  if (cell.colSpan > 1) attrs.colSpan = cell.colSpan
  if (cell.rowSpan > 1) attrs.rowSpan = cell.rowSpan
  if (cell.diffIdx != null) attrs['data-diff-idx'] = String(cell.diffIdx)
  if (cell.styleHint != null && cell.styleHint !== '') attrs.title = cell.styleHint

  const content = cell.runs.length === 0
    ? '\u00a0'
    : renderRichDiffRuns(cell.runs, keyPrefix + '-r' + String(cell.col))

  return h(tag, attrs, content)
}

function renderRedlineTableSide(
  tableSide: RedlineTableSideRender,
  side: 'left' | 'right',
  docFormat: DocFormatRecord | null | undefined,
  activeDiffIdx: number,
  keyPrefix: string,
  pairKey: string,
  onSyncHorizontalScroll?: (pairKey: string, sourceSide: 'left' | 'right', scrollLeft: number) => void,
): unknown {
  const preset = tableSide.meta?.tableStyle ?? docFormat?.table?.style ?? 'grid'
  const colCount = Math.max(1, tableSide.colCount)
  const isWide = colCount >= 7
  const explicitWidths = tableSide.meta?.colWidths
  const tblStyle: Record<string, string | number> = {}
  if (tableSide.meta?.fontSize != null && Number.isFinite(tableSide.meta.fontSize)) {
    tblStyle.fontSize = String(tableSide.meta.fontSize) + 'pt'
  }
  // 宽表（如 15+ 列财务测算表）保障每列合理可读宽度，避免被强行均分挤成逐字竖排折行
  if (isWide) {
    tblStyle.minWidth = String(colCount * 82) + 'px'
  }

  const colWidthPcts = explicitWidths != null && explicitWidths.length === colCount
    ? (() => {
      const sum = explicitWidths.reduce((a, b) => a + Math.max(0.5, b), 0)
      return sum > 0 ? explicitWidths.map((w) => ((Math.max(0.5, w) / sum) * 100).toFixed(2) + '%') : null
    })()
    : null

  return h('div', {
    className: 'sw-rl-tblwrap' + (isWide ? ' is-wide' : ''),
    'data-rl-tblpair': pairKey,
    'data-rl-tblside': side,
    onScroll: onSyncHorizontalScroll == null
      ? undefined
      : (e: { currentTarget: HTMLDivElement }) => {
        onSyncHorizontalScroll(pairKey, side, e.currentTarget.scrollLeft)
      },
  },
    h('table', {
      className: 'sw-rl-tbl ' + tableStyleClassName(preset) + (isWide ? ' is-wide' : ''),
      style: tblStyle,
    },
      colWidthPcts != null
        ? h('colgroup', null, colWidthPcts.map((pct, ci) => h('col', { key: keyPrefix + '-col' + String(ci), style: { width: pct } })))
        : null,
      h('tbody', null, tableSide.rows.map((row) => {
        const rowCls = [
          'sw-rl-tr',
          row.rowKind === 'del' ? 'is-del' : row.rowKind === 'ins' ? 'is-ins' : '',
          row.rowDiffIdx != null && row.rowDiffIdx === activeDiffIdx ? 'is-jump-active' : '',
        ].filter(Boolean).join(' ')
        const trAttrs: Record<string, unknown> = {
          key: keyPrefix + '-tr' + String(row.rowIdx),
          className: rowCls,
        }
        if (row.rowDiffIdx != null) trAttrs['data-diff-idx'] = String(row.rowDiffIdx)
        if (row.rowHeightPt != null && Number.isFinite(row.rowHeightPt) && row.rowHeightPt > 0) {
          trAttrs.style = { height: String(Math.round(row.rowHeightPt * (4 / 3))) + 'px' }
        }
        return h('tr', trAttrs,
          row.cells.map((cell) => renderTableCellNode(
            cell,
            side,
            tableSide,
            preset,
            activeDiffIdx,
            keyPrefix + '-r' + String(row.rowIdx),
          )),
        )
      })),
    ),
  )
}

export function renderSingleRenderedLine(
  parsed: ParsedDiffLine,
  diffMode: 'same' | 'del' | 'ins',
  dir: string | undefined,
  keyPrefix: string,
  resolveImg?: (rel: string) => string,
  onPreviewImage?: (src: string) => void,
  imgTitle?: string,
  hideImageAltCaption?: boolean,
): unknown {
  if (parsed.kind === 'directive') {
    return h('div', { className: 'sw-rl-block-wrap' },
      renderAiBadgeNode(parsed.aiBadge, keyPrefix + '-ai'),
      renderDirectiveNode(parsed, diffMode, keyPrefix + '-dir'),
    )
  }
  if (parsed.kind === 'image') {
    const src = dir != null && dir !== ''
      ? (resolveImg != null ? resolveImg(parsed.path) : contentMediaUrl(dir, parsed.path))
      : ''
    const alignItems = parsed.align === 'left' ? 'flex-start' : parsed.align === 'right' ? 'flex-end' : 'center'
    return h('div', { className: 'sw-rl-imgbox', style: { alignItems } },
      renderAiBadgeNode(parsed.aiBadge, keyPrefix + '-ai'),
      src !== ''
        ? h(RotatedImage, {
          className: 'sw-rl-img',
          src,
          alt: parsed.alt,
          loading: 'lazy',
          rotate: parsed.rotate,
          title: onPreviewImage != null ? (imgTitle ?? '点击放大查看原图') : undefined,
          style: {
            ...(onPreviewImage != null ? { cursor: 'zoom-in' } : {}),
            ...(parsed.width != null ? { width: String(parsed.width) + 'cm', maxWidth: '100%' } : {}),
          },
          onClick: onPreviewImage != null ? () => onPreviewImage(src) : undefined,
        })
        : null,
      hideImageAltCaption === true
        ? null
        : h('span', { className: 'sw-rl-imgcap' }, (parsed.alt !== '' ? parsed.alt : parsed.path)),
    )
  }
  if (parsed.kind === 'ai-placeholder') {
    const runs = parseInlineRichRuns(parsed.body).map((r) => ({ ...r, diff: diffMode }))
    return h('div', { className: 'sw-rl-ai-ph' },
      renderAiBadgeNode(parsed.aiBadge ?? { aiKey: parsed.aiKey, prompt: parsed.prompt, deps: parsed.deps }, keyPrefix + '-ai'),
      h('div', { className: 'sw-rl-ai-ph-body' }, renderRichDiffRuns(runs, keyPrefix)),
    )
  }
  const runs = parseInlineRichRuns(parsed.body).map((r) => ({ ...r, diff: diffMode }))
  if (parsed.aiBadge != null) {
    return h('div', { className: 'sw-rl-block-wrap' },
      renderAiBadgeNode(parsed.aiBadge, keyPrefix + '-ai'),
      h('div', null, renderRichDiffRuns(runs, keyPrefix)),
    )
  }
  return renderRichDiffRuns(runs, keyPrefix)
}

/** 左右两列渲染对照视图：红/蓝差异高亮、真合并表格对比、排版指令语义化与 AI 段落脱壳 */
export function RedlineView(props: RedlineViewProps): unknown {
  const canEdit = props.canEditRight === true && props.dir != null && props.dir !== '' && props.nodeId != null && props.nodeId !== ''
  const [showSame, setShowSame] = useState(true)
  const [editModalOpen, setEditModalOpen] = useState(false)
  const [activeDiffIdx, setActiveDiffIdx] = useState(-1)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const scrollSyncLockRef = useRef(false)

  useEffect(() => {
    setEditModalOpen(false)
  }, [props.rightLabel, props.nodeId, canEdit])

  useEffect(() => {
    setActiveDiffIdx(-1)
  }, [props.left, props.right])

  const prepared = useMemo(
    () => prepareRedlineDiff(props.left, props.right, {
      leftMediaSha1Map: props.leftMediaSha1Map,
      rightMediaSha1Map: props.rightMediaSha1Map,
      parseRichRuns: parseInlineRichRuns,
    }),
    [props.left, props.right, props.leftMediaSha1Map, props.rightMediaSha1Map],
  )

  const stats = prepared.stats
  const diffCount = prepared.diffCount
  const summary = stats.changed === 0
    ? '两版内容一致'
    : '+' + String(stats.added) + ' 段新增 · −' + String(stats.removed) + ' 段删除 · ' + String(stats.replaced) + ' 段修改 · ' + String(stats.same) + ' 段未变'

  const handleSyncTableScroll = (pairKey: string, sourceSide: 'left' | 'right', scrollLeft: number): void => {
    if (scrollSyncLockRef.current) return
    const root = bodyRef.current
    if (root == null) return
    const targetSide = sourceSide === 'left' ? 'right' : 'left'
    const wraps = root.querySelectorAll<HTMLDivElement>('[data-rl-tblpair="' + pairKey + '"][data-rl-tblside="' + targetSide + '"]')
    if (wraps.length === 0) return
    scrollSyncLockRef.current = true
    wraps.forEach((el) => {
      if (Math.abs(el.scrollLeft - scrollLeft) > 1) el.scrollLeft = scrollLeft
    })
    requestAnimationFrame(() => {
      scrollSyncLockRef.current = false
    })
  }

  const jumpToDiff = (delta: -1 | 1): void => {
    if (diffCount <= 0) return
    const nextIdx = activeDiffIdx < 0
      ? (delta > 0 ? 0 : diffCount - 1)
      : (activeDiffIdx + delta + diffCount) % diffCount
    setActiveDiffIdx(nextIdx)
    const root = bodyRef.current
    if (root == null) return
    const cells = root.querySelectorAll<HTMLElement>('[data-diff-idx="' + String(nextIdx) + '"]')
    if (cells.length === 0) return
    let target: HTMLElement | null = null
    for (const cell of cells) {
      const hit = cell.querySelector<HTMLElement>('.sw-rl-delto, .sw-rl-insto, .sw-rl-fmt, .sw-rl-fmt-tag')
      if (hit != null) { target = hit; break }
    }
    if (target == null) {
      for (const cell of cells) {
        if (!cell.classList.contains('empty')) { target = cell; break }
      }
    }
    const scrollTarget = target ?? cells[0]
    if (scrollTarget != null && typeof scrollTarget.scrollIntoView === 'function') {
      scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' })
      // 若命中的是宽表内单元格，同步对侧表格的横向滚动位置
      const wrap = scrollTarget.closest<HTMLDivElement>('.sw-rl-tblwrap')
      if (wrap != null) {
        const pKey = wrap.getAttribute('data-rl-tblpair')
        const sSide = wrap.getAttribute('data-rl-tblside')
        if (pKey != null && (sSide === 'left' || sSide === 'right')) {
          setTimeout(() => {
            handleSyncTableScroll(pKey, sSide, wrap.scrollLeft)
          }, 120)
        }
      }
    }
  }

  const guardApiRef = useRef<{ requestClose: () => void; requestSwitch: (run: () => void) => void; isDirty: () => boolean }>({
    requestClose: () => {},
    requestSwitch: (run) => { run() },
    isDirty: () => false,
  })
  guardApiRef.current.requestClose = () => {
    if (editModalOpen) return
    props.modalHeader?.onClose?.()
  }
  guardApiRef.current.requestSwitch = (run: () => void) => {
    if (editModalOpen) return
    run()
  }
  guardApiRef.current.isDirty = () => false
  useEffect(() => {
    props.onDirtyChange?.(false)
  }, [props.onDirtyChange])
  useEffect(() => {
    if (props.guardRef == null) return
    props.guardRef.current = guardApiRef.current
    return () => {
      if (props.guardRef != null && props.guardRef.current === guardApiRef.current) {
        props.guardRef.current = null
      }
    }
  }, [props.guardRef])

  const rows: unknown[] = []
  let sameRun = 0
  const flushSame = (key: number): void => {
    if (sameRun <= 0) return
    if (!showSame) {
      rows.push(h('button', {
        type: 'button',
        className: 'sw-rl-samebar',
        key: 's' + String(key),
        onClick: () => setShowSame(true),
      }, '⋯ ' + String(sameRun) + ' 段未变（点击展开原文）'))
    }
    sameRun = 0
  }

  const pairImgAction = (lp: ParsedDiffLine | null, rp: ParsedDiffLine | null, changed: boolean): { onClick?: (src: string) => void; tip?: string } => {
    if (props.onCompareImagePair != null && lp?.kind === 'image' && rp?.kind === 'image' && props.dir != null && props.dir !== '') {
      const leftSrc = props.leftResolveImageSrc != null ? props.leftResolveImageSrc(lp.path) : contentMediaUrl(props.dir, lp.path)
      const rightSrc = props.rightResolveImageSrc != null ? props.rightResolveImageSrc(rp.path) : contentMediaUrl(props.dir, rp.path)
      if (leftSrc !== '' && rightSrc !== '') {
        return {
          tip: '点击双图同步放大对比',
          onClick: () => props.onCompareImagePair!({
            leftSrc, rightSrc, leftLabel: props.leftLabel ?? '旧版', rightLabel: props.rightLabel ?? '新版',
            title: rp.alt || lp.alt || rp.path, changed,
          }),
        }
      }
    }
    return { onClick: props.onPreviewImage }
  }

  prepared.items.forEach((item, idx) => {
    if (item.kind === 'same') {
      sameRun += 1
      if (showSame) {
        const imgAct = pairImgAction(item.lp, item.rp, false)
        const hideLeftCap = item.lp.kind === 'image' && hasAdjacentFigureCaption(prepared.items, idx, 'left')
        const hideRightCap = item.rp.kind === 'image' && hasAdjacentFigureCaption(prepared.items, idx, 'right')
        rows.push(h('div', { className: 'sw-rl-row', key: item.key },
          h('div', {
            className: 'sw-rl-cell left same ' + diffLineKindClass(item.lp),
          }, renderSingleRenderedLine(item.lp, 'same', props.dir, item.key + '-l', props.leftResolveImageSrc, imgAct.onClick, imgAct.tip, hideLeftCap)),
          h('div', {
            className: 'sw-rl-cell right same ' + diffLineKindClass(item.rp),
          }, renderSingleRenderedLine(item.rp, 'same', props.dir, item.key + '-r', props.rightResolveImageSrc, imgAct.onClick, imgAct.tip, hideRightCap)),
        ))
      }
      return
    }

    if (item.kind === 'table-same') {
      sameRun += 1
      if (showSame) {
        rows.push(h('div', { className: 'sw-rl-row', key: item.key },
          h('div', { className: 'sw-rl-cell left same is-table-block' },
            renderAiBadgeNode(item.leftTable.aiBadge, item.key + '-lai'),
            renderRedlineTableSide(item.leftTable, 'left', props.docFormat, activeDiffIdx, item.key + '-lt', item.key, handleSyncTableScroll),
          ),
          h('div', { className: 'sw-rl-cell right same is-table-block' },
            renderAiBadgeNode(item.rightTable.aiBadge, item.key + '-rai'),
            renderRedlineTableSide(item.rightTable, 'right', props.docFormat, activeDiffIdx, item.key + '-rt', item.key, handleSyncTableScroll),
          ),
        ))
      }
      return
    }

    flushSame(idx)

    if (item.kind === 'table-del') {
      const activeCls = activeDiffIdx === item.diffIdx ? ' is-jump-active' : ''
      const diffAttr = String(item.diffIdx)
      rows.push(h('div', { className: 'sw-rl-row', key: item.key },
        h('div', {
          className: 'sw-rl-cell left del is-table-block' + activeCls,
          'data-diff-idx': diffAttr,
        },
          renderAiBadgeNode(item.leftTable.aiBadge, item.key + '-lai'),
          renderRedlineTableSide(item.leftTable, 'left', props.docFormat, activeDiffIdx, item.key + '-lt', item.key),
        ),
        h('div', {
          className: 'sw-rl-cell right empty' + activeCls,
          'data-diff-idx': diffAttr,
          'aria-hidden': 'true',
        }),
      ))
      return
    }

    if (item.kind === 'table-ins') {
      const activeCls = activeDiffIdx === item.diffIdx ? ' is-jump-active' : ''
      const diffAttr = String(item.diffIdx)
      rows.push(h('div', { className: 'sw-rl-row', key: item.key },
        h('div', {
          className: 'sw-rl-cell left empty' + activeCls,
          'data-diff-idx': diffAttr,
          'aria-hidden': 'true',
        }),
        h('div', {
          className: 'sw-rl-cell right ins is-table-block' + activeCls,
          'data-diff-idx': diffAttr,
        },
          renderAiBadgeNode(item.rightTable.aiBadge, item.key + '-rai'),
          renderRedlineTableSide(item.rightTable, 'right', props.docFormat, activeDiffIdx, item.key + '-rt', item.key),
        ),
      ))
      return
    }

    if (item.kind === 'table-diff') {
      const tableOnlyActive = item.tableDiffIdx != null && activeDiffIdx === item.tableDiffIdx
      const activeCls = tableOnlyActive ? ' is-jump-active' : ''
      const fmtBar = item.fmtTags.length > 0
        ? h('div', { className: 'sw-rl-fmt-bar' },
          item.fmtTags.map((tag, ti) => h('span', { className: 'sw-rl-fmt-tag', key: 'ft-' + String(ti), title: tag }, tag)),
        )
        : null
      const leftAttrs: Record<string, unknown> = {
        className: 'sw-rl-cell left rep-l is-table-block' + (item.fmtTags.length > 0 ? ' has-fmt-chg' : '') + activeCls,
      }
      const rightAttrs: Record<string, unknown> = {
        className: 'sw-rl-cell right rep-r is-table-block' + (item.fmtTags.length > 0 ? ' has-fmt-chg' : '') + activeCls,
      }
      if (item.tableDiffIdx != null) {
        leftAttrs['data-diff-idx'] = String(item.tableDiffIdx)
        rightAttrs['data-diff-idx'] = String(item.tableDiffIdx)
      }
      rows.push(h('div', { className: 'sw-rl-row', key: item.key },
        h('div', leftAttrs,
          renderAiBadgeNode(item.leftTable.aiBadge, item.key + '-lai'),
          fmtBar,
          renderRedlineTableSide(item.leftTable, 'left', props.docFormat, activeDiffIdx, item.key + '-lt', item.key, handleSyncTableScroll),
        ),
        h('div', rightAttrs,
          renderAiBadgeNode(item.rightTable.aiBadge, item.key + '-rai'),
          fmtBar,
          renderRedlineTableSide(item.rightTable, 'right', props.docFormat, activeDiffIdx, item.key + '-rt', item.key, handleSyncTableScroll),
        ),
      ))
      return
    }

    const activeCls = activeDiffIdx === item.diffIdx ? ' is-jump-active' : ''
    const diffAttr = String(item.diffIdx)

    if (item.kind === 'del') {
      const hideLeftCap = item.lp.kind === 'image' && hasAdjacentFigureCaption(prepared.items, idx, 'left')
      rows.push(h('div', { className: 'sw-rl-row', key: item.key },
        h('div', {
          className: 'sw-rl-cell left del ' + diffLineKindClass(item.lp) + activeCls,
          'data-diff-idx': diffAttr,
        }, renderSingleRenderedLine(item.lp, 'del', props.dir, item.key, props.leftResolveImageSrc, props.onPreviewImage, undefined, hideLeftCap)),
        h('div', {
          className: 'sw-rl-cell right empty' + activeCls,
          'data-diff-idx': diffAttr,
          'aria-hidden': 'true',
        }),
      ))
      return
    }

    if (item.kind === 'ins') {
      const hideRightCap = item.rp.kind === 'image' && hasAdjacentFigureCaption(prepared.items, idx, 'right')
      rows.push(h('div', { className: 'sw-rl-row', key: item.key },
        h('div', {
          className: 'sw-rl-cell left empty' + activeCls,
          'data-diff-idx': diffAttr,
          'aria-hidden': 'true',
        }),
        h('div', {
          className: 'sw-rl-cell right ins ' + diffLineKindClass(item.rp) + activeCls,
          'data-diff-idx': diffAttr,
        }, renderSingleRenderedLine(item.rp, 'ins', props.dir, item.key, props.rightResolveImageSrc, props.onPreviewImage, undefined, hideRightCap)),
      ))
      return
    }

    if (item.kind === 'replace-directive') {
      const fmtBar = item.fmtDesc !== ''
        ? h('div', { className: 'sw-rl-fmt-bar' }, h('span', { className: 'sw-rl-fmt-tag', title: item.fmtDesc }, item.fmtDesc))
        : null
      rows.push(h('div', { className: 'sw-rl-row', key: item.key },
        h('div', {
          className: 'sw-rl-cell left rep-l is-directive has-fmt-chg' + activeCls,
          'data-diff-idx': diffAttr,
        },
          fmtBar,
          renderDirectiveNode(item.lp, 'rep-l', item.key + '-ldir'),
        ),
        h('div', {
          className: 'sw-rl-cell right rep-r is-directive has-fmt-chg' + activeCls,
          'data-diff-idx': diffAttr,
        },
          fmtBar,
          renderDirectiveNode(item.rp, 'rep-r', item.key + '-rdir'),
        ),
      ))
      return
    }

    if (item.kind === 'replace-rich') {
      const hasFmt = item.kindChanged || item.fmtDesc !== ''
      const leftTopTag = item.fmtDesc !== ''
        ? h('div', { className: 'sw-rl-fmt-bar' },
          item.kindChanged ? h('span', { className: 'sw-rl-fmt-tag', title: item.kindDesc }, blockKindLabel(item.lp)) : null,
          h('span', { className: 'sw-rl-fmt-tag', title: item.fmtDesc }, item.fmtDesc),
        )
        : (item.kindChanged ? h('span', { className: 'sw-rl-fmt-tag', title: item.kindDesc }, blockKindLabel(item.lp)) : null)
      const rightTopTag = item.fmtDesc !== ''
        ? h('div', { className: 'sw-rl-fmt-bar' },
          item.kindChanged ? h('span', { className: 'sw-rl-fmt-tag', title: item.kindDesc }, blockKindLabel(item.rp)) : null,
          h('span', { className: 'sw-rl-fmt-tag', title: item.fmtDesc }, item.fmtDesc),
        )
        : (item.kindChanged ? h('span', { className: 'sw-rl-fmt-tag', title: item.kindDesc }, blockKindLabel(item.rp)) : null)
      rows.push(h('div', { className: 'sw-rl-row', key: item.key },
        h('div', {
          className: 'sw-rl-cell left rep-l ' + diffLineKindClass(item.lp) + (hasFmt ? ' has-fmt-chg' : '') + activeCls,
          'data-diff-idx': diffAttr,
        },
          renderAiBadgeNode(item.lp.aiBadge ?? (item.lp.kind === 'ai-placeholder' ? { aiKey: item.lp.aiKey, prompt: item.lp.prompt, deps: item.lp.deps } : undefined), item.key + '-lai'),
          leftTopTag,
          renderRichDiffRuns(item.leftRuns, item.key + '-l'),
        ),
        h('div', {
          className: 'sw-rl-cell right rep-r ' + diffLineKindClass(item.rp) + (hasFmt ? ' has-fmt-chg' : '') + activeCls,
          'data-diff-idx': diffAttr,
        },
          renderAiBadgeNode(item.rp.aiBadge ?? (item.rp.kind === 'ai-placeholder' ? { aiKey: item.rp.aiKey, prompt: item.rp.prompt, deps: item.rp.deps } : undefined), item.key + '-rai'),
          rightTopTag,
          renderRichDiffRuns(item.rightRuns, item.key + '-r'),
        ),
      ))
      return
    }

    const fmtBar = item.fmtDesc !== ''
      ? h('div', { className: 'sw-rl-fmt-bar' }, h('span', { className: 'sw-rl-fmt-tag', title: item.fmtDesc }, item.fmtDesc))
      : null
    const fbImgAct = pairImgAction(item.lp, item.rp, true)
    const hideLeftFbCap = item.lp?.kind === 'image' && hasAdjacentFigureCaption(prepared.items, idx, 'left')
    const hideRightFbCap = item.rp?.kind === 'image' && hasAdjacentFigureCaption(prepared.items, idx, 'right')
    rows.push(h('div', { className: 'sw-rl-row', key: item.key },
      item.lp != null
        ? h('div', {
          className: 'sw-rl-cell left rep-l ' + diffLineKindClass(item.lp) + (item.fmtDesc !== '' ? ' has-fmt-chg' : '') + activeCls,
          'data-diff-idx': diffAttr,
        },
          fmtBar,
          renderSingleRenderedLine(item.lp, 'del', props.dir, item.key + '-lf', props.leftResolveImageSrc, fbImgAct.onClick, fbImgAct.tip, hideLeftFbCap),
        )
        : h('div', {
          className: 'sw-rl-cell left empty' + activeCls,
          'data-diff-idx': diffAttr,
          'aria-hidden': 'true',
        }),
      item.rp != null
        ? h('div', {
          className: 'sw-rl-cell right rep-r ' + diffLineKindClass(item.rp) + (item.fmtDesc !== '' ? ' has-fmt-chg' : '') + activeCls,
          'data-diff-idx': diffAttr,
        },
          fmtBar,
          renderSingleRenderedLine(item.rp, 'ins', props.dir, item.key + '-rf', props.rightResolveImageSrc, fbImgAct.onClick, fbImgAct.tip, hideRightFbCap),
        )
        : h('div', {
          className: 'sw-rl-cell right empty' + activeCls,
          'data-diff-idx': diffAttr,
          'aria-hidden': 'true',
        }),
    ))
  })
  flushSame(-1)

  const leftTitle = '原文（' + (props.leftLabel ?? '旧版') + '）'
  const rightTitle = '修改后（' + (props.rightLabel ?? '新版') + '）'

  const openEditBtn = canEdit
    ? h('button', {
      type: 'button',
      className: 'sw-mini pri',
      title: '打开全站统一正文编辑弹窗编辑当前最新版本，保存后自动归档新版本并刷新对比',
      onClick: () => {
        props.onStartEdit?.()
        setEditModalOpen(true)
      },
    }, h(UiIcon, { name: 'edit' }), '编辑')
    : null

  const jumpControls = diffCount >= 1
    ? h('span', { className: 'sw-rl-jump', key: 'jmp' },
      h('button', {
        type: 'button',
        className: 'sw-mini',
        title: '定位到上一处差异',
        onClick: () => jumpToDiff(-1),
      }, '↑ 上一处'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        title: '定位到下一处差异',
        onClick: () => jumpToDiff(1),
      }, '↓ 下一处'),
      h('span', { className: 'sw-rl-jump-pos' },
        '第 ' + String(activeDiffIdx >= 0 ? activeDiffIdx + 1 : 0) + '/' + String(diffCount) + ' 处',
      ),
    )
    : null

  return h('div', { className: 'sw-rl' },
    props.modalHeader != null
      ? h(VersionDiffModalHeader, {
        title: props.modalHeader.title,
        sub: props.modalHeader.sub,
        summary,
        approximate: stats.approximate,
        diffCount,
        activeDiffIdx,
        onJump: jumpToDiff,
        showSame,
        canToggleShowSame: stats.same > 0 && stats.changed > 0,
        onToggleShowSame: () => setShowSame((v) => !v),
        editButton: openEditBtn,
        extraAction: props.modalHeader.extraAction,
        fullscreen: props.modalHeader.fullscreen,
        onToggleFullscreen: props.modalHeader.onToggleFullscreen,
        onClose: props.modalHeader.onClose,
      })
      : h('div', { className: 'sw-rl-top' },
        h('span', { className: 'sw-rl-stats' }, summary),
        stats.approximate ? h('span', { className: 'sw-warn' }, '文档过长，已退化为整段对照') : null,
        h('span', { className: 'sw-grow' }),
        jumpControls,
        stats.same > 0 && stats.changed > 0
          ? h('button', { type: 'button', className: 'sw-mini', onClick: () => setShowSame((v) => !v) },
            showSame ? '只看变化段落' : '显示完整原文')
          : null,
      ),
    props.compareNotice != null && props.compareNotice !== ''
      ? h(AlertBanner, { tone: 'warning', className: 'sw-rl-cmp-notice' }, props.compareNotice)
      : null,
    props.mediaNotice != null && props.mediaNotice !== ''
      ? h(AlertBanner, { tone: 'info' }, props.mediaNotice)
      : null,
    h('div', { className: 'sw-rl-body rendered', ref: bodyRef },
      (() => {
        const hasPickers = props.versionOptions != null && props.versionOptions.length > 0
          && props.leftVersion != null && props.rightVersion != null
        const versionSelectOptions = hasPickers
          ? props.versionOptions!.map((opt) => ({ value: String(opt.n), label: opt.label }))
          : []
        const searchableVersions = versionSelectOptions.length > 8
        const resolvedLeftHead = props.leftHeadExtra ?? (hasPickers
          ? h('div', { className: 'sw-rl-head-pick' },
            h('span', { className: 'sw-rl-head-lbl' }, '基准'),
            h(UiSelectMenu, {
              className: 'sw-cmp-sel',
              ariaLabel: '基准版（左列）',
              disabled: props.compareBusy === true,
              value: String(props.leftVersion),
              options: versionSelectOptions,
              searchable: searchableVersions,
              searchPlaceholder: '搜索版本…',
              menuMinWidth: 180,
              onChange: (v: string) => {
                const n = Number(v)
                if (Number.isFinite(n) && n > 0 && props.onChangeLeft != null) props.onChangeLeft(n)
              },
            }),
            props.onSwap != null
              ? h('button', {
                type: 'button',
                className: 'sw-mini sw-rl-swap',
                disabled: props.compareBusy === true,
                title: '互换左右两版',
                onClick: () => props.onSwap?.(),
              }, '互换')
              : null,
          )
          : null)
        const resolvedRightHead = props.rightHeadExtra ?? (hasPickers
          ? h('div', { className: 'sw-rl-head-pick' },
            h('span', { className: 'sw-rl-head-lbl' }, '对比'),
            h(UiSelectMenu, {
              className: 'sw-cmp-sel',
              ariaLabel: '对比版（右列）',
              disabled: props.compareBusy === true,
              value: String(props.rightVersion),
              options: versionSelectOptions,
              searchable: searchableVersions,
              searchPlaceholder: '搜索版本…',
              menuMinWidth: 180,
              onChange: (v: string) => {
                const n = Number(v)
                if (Number.isFinite(n) && n > 0 && props.onChangeRight != null) props.onChangeRight(n)
              },
            }),
          )
          : null)
        return h('div', { className: 'sw-rl-grid' },
          h('div', { className: 'sw-rl-head left', title: resolvedLeftHead == null ? leftTitle : undefined },
            resolvedLeftHead != null
              ? resolvedLeftHead
              : h('span', { className: 'sw-rl-head-t' }, leftTitle),
          ),
          h('div', { className: 'sw-rl-head right', title: resolvedRightHead == null ? rightTitle : undefined },
            resolvedRightHead != null
              ? resolvedRightHead
              : h('span', { className: 'sw-rl-head-t' }, rightTitle),
            props.modalHeader == null && canEdit ? h('span', { className: 'sw-grow' }) : null,
            props.modalHeader == null ? openEditBtn : null,
          ),
          ...(rows.length === 0 ? [h('div', { className: 'sw-rl-empty', key: 'empty' }, '两版均为空内容')] : rows),
        )
      })(),
    ),
    editModalOpen && canEdit
      ? h(ArtifactEditModal, {
        dir: props.dir!,
        nodeId: props.nodeId!,
        title: '编辑节点内容',
        sub: (props.nodeTitle != null && props.nodeTitle !== '' ? props.nodeTitle + ' · ' : '') + (props.rightLabel ?? '当前版'),
        headingNum: props.chapterNum,
        chapterNum: props.chapterNum,
        nodeTitle: props.nodeTitle,
        initialText: props.right,
        initialSha1: props.rightSha1,
        defaultView: 'edit',
        variant: 'preview',
        toast: props.toast ?? (() => {}),
        onMediaRevChange: () => { props.onMediaSaved?.() },
        onSavedResult: (saved) => {
          setEditModalOpen(false)
          props.onRightSaved?.(saved)
        },
        onSaved: () => { setEditModalOpen(false) },
        onClose: () => setEditModalOpen(false),
      })
      : null,
  )
}
