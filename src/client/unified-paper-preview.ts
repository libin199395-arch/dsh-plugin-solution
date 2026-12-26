/**
 * 全站共享只读仿真纸面预览组件与生效排版格式 Hook（独立模块，不向 unified-doc-shell.ts 引入 mdview/blockparse 依赖）：
 *  - `useEffectiveDocFormat(projectDir)`：加载全局或项目级生效排版格式并监听 `FORMAT_CHANGED_EVENT` 实时热刷新；
 *  - `splitPreviewMarkdownToSheets(markdown, docFormat)`：复用 `parseEditableBlocks` + `splitEditableBlocksIntoSheets`
 *    支持横向分节、A3 幅面、手动分页符与 `image.pageRules` 独立分页拆分；
 *  - `UnifiedPaperDocumentPreview`：桌面/平板态渲染标准舞台（`.sw-edpane-prev.is-paper-canvas.sw-orig-paper-canvas`）
 *    + 多纸面 `.sw-a4-paper` 白纸保护区与 `.sw-be-pagegap` 纸缝；手机紧凑态清爽直铺 `ArtPreview(docFormat)`。
 */
import { createElement as h, useEffect, useMemo, useState } from 'react'
import { normalizeDocOrientation, normalizeDocPaperSize } from '../doc-metrics.js'
import type { DocFormatRecord } from '../formatlib.js'
import { matchStandalonePageRule } from '../imagepagerule.js'
import { parseEditableBlocks, splitEditableBlocksIntoSheets, type EditableBlock, type SheetSeg } from './blockparse.js'
import { CoverPreview, type CoverPreviewLine } from './cover-render.js'
import { FORMAT_CHANGED_EVENT, loadEffectiveFormat } from './doc-render.js'
import { ArtPreview } from './mdview.js'
import { buildCoverPreviewFormatForOriginal } from './original-rich-preview.js'
import { a4PaperClassName } from './unified-doc-shell.js'

const CM_PX = 96 / 2.54

export interface EffectiveDocFormatState {
  docFormat: DocFormatRecord | null
  padStyle: Record<string, string | number>
  defaultPaperSize: 'A4' | 'A3'
  defaultOrientation: 'portrait' | 'landscape'
}

/** 按 docFormat.page.margins（默认 2.54 / 2.54 / 3.17 / 3.17 cm）计算纸面内边距 */
export function computeDocPadStyle(docFormat: DocFormatRecord | null): Record<string, string | number> {
  const m = docFormat?.page?.margins
  const mTop = Math.round((m?.top ?? 2.54) * CM_PX)
  const mBot = Math.round((m?.bottom ?? 2.54) * CM_PX)
  const mLeft = Math.round((m?.left ?? 3.17) * CM_PX)
  const mRight = Math.round((m?.right ?? 3.17) * CM_PX)
  return { padding: `${mTop}px ${mRight}px ${mBot}px ${mLeft}px` }
}

/**
 * 加载全局或指定项目的生效排版格式，并订阅 `FORMAT_CHANGED_EVENT` 实时热刷新。
 */
export function useEffectiveDocFormat(projectDir = ''): EffectiveDocFormatState {
  const dir = String(projectDir ?? '').trim()
  const [docFormat, setDocFormat] = useState<DocFormatRecord | null>(null)

  useEffect(() => {
    let alive = true
    const loadFmt = (force = false): void => {
      void loadEffectiveFormat(dir, force).then((f) => {
        if (alive) setDocFormat(f)
      })
    }
    loadFmt(false)
    const onChanged = (): void => loadFmt(true)
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(FORMAT_CHANGED_EVENT, onChanged)
    }
    return () => {
      alive = false
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener(FORMAT_CHANGED_EVENT, onChanged)
      }
    }
  }, [dir])

  const padStyle = useMemo<Record<string, string | number>>(
    () => computeDocPadStyle(docFormat),
    [docFormat],
  )
  const defaultPaperSize = normalizeDocPaperSize(docFormat?.page?.size)
  const defaultOrientation = normalizeDocOrientation(docFormat?.page?.orientation)

  return {
    docFormat,
    padStyle,
    defaultPaperSize,
    defaultOrientation,
  }
}

export interface PreviewPaperSheet {
  paperSize: 'A4' | 'A3'
  orientation: 'portrait' | 'landscape'
  standaloneImage?: boolean
  standaloneKind?: 'image' | 'table'
  ruleLabel?: string
  divider: SheetSeg<EditableBlock>['divider']
  markdown: string
}

/**
 * 纯函数：将预览 Markdown 按 `docFormat` 默认幅面/方向、文档内分节/分页指令以及
 * `docFormat.image.pageRules` 拆分为若干仿真纸页切片。
 * 空内容或无分节时稳定返回 1 张默认纸页，不丢失任何内容或块级样式指令。
 */
export function splitPreviewMarkdownToSheets(
  markdown: string,
  docFormat: DocFormatRecord | null = null,
): PreviewPaperSheet[] {
  const defaultPaperSize = normalizeDocPaperSize(docFormat?.page?.size)
  const defaultOrientation = normalizeDocOrientation(docFormat?.page?.orientation)
  const src = String(markdown ?? '')
  if (src.trim() === '') {
    return [{
      paperSize: defaultPaperSize,
      orientation: defaultOrientation,
      divider: null,
      markdown: '',
    }]
  }

  const blocks = parseEditableBlocks(src)
  if (blocks.length === 0) {
    return [{
      paperSize: defaultPaperSize,
      orientation: defaultOrientation,
      divider: null,
      markdown: src,
    }]
  }

  const rules = docFormat?.image?.pageRules
  const segs = splitEditableBlocksIntoSheets(blocks, {
    initialPaperSize: defaultPaperSize,
    initialOrientation: defaultOrientation,
    matchRule: (cap, p) => matchStandalonePageRule('image', cap, p, rules),
    matchTableRule: (cap) => matchStandalonePageRule('table', cap, undefined, rules),
    mapItem: (blk) => blk,
  })

  if (segs.length === 1 && segs[0].standaloneImage !== true) {
    return [{
      paperSize: segs[0].paperSize,
      orientation: segs[0].orientation,
      divider: null,
      markdown: src,
    }]
  }

  const nonEmpty: PreviewPaperSheet[] = []
  for (const seg of segs) {
    if (seg.items.length === 0) continue
    const sliceMd = seg.items.map((blk) => blk.raw).join('\n\n')
    nonEmpty.push({
      paperSize: seg.paperSize,
      orientation: seg.orientation,
      ...(seg.standaloneImage === true ? { standaloneImage: true } : {}),
      ...(seg.standaloneKind != null ? { standaloneKind: seg.standaloneKind } : {}),
      ...(seg.ruleLabel != null ? { ruleLabel: seg.ruleLabel } : {}),
      divider: nonEmpty.length === 0 ? null : seg.divider,
      markdown: sliceMd,
    })
  }

  if (nonEmpty.length === 0) {
    const tail = segs[segs.length - 1]
    return [{
      paperSize: tail?.paperSize ?? defaultPaperSize,
      orientation: tail?.orientation ?? defaultOrientation,
      divider: null,
      markdown: '',
    }]
  }

  return nonEmpty
}

export interface UnifiedPaperDocumentPreviewProps {
  markdown: string
  docFormat: DocFormatRecord | null
  padStyle?: Record<string, string | number>
  isCompactMobile: boolean
  zoom?: number
  dir?: string
  rev?: number
  headerNode?: unknown
  footerNode?: unknown
  /** 可选：长篇 `.docx` 前置高保真封面/扉页（通过 `CoverPreview` 逐页渲染后以「正文开始」纸缝自然衔接正文章节） */
  frontCoverLines?: ReadonlyArray<Record<string, unknown>>
  onPreviewImage?: (src: string) => void
  canvasRef?: { current: HTMLDivElement | null }
  className?: string
}

/**
 * 全站统一只读仿真纸面文档预览组件（桌面/平板多纸面 A4/A3 白纸舞台 + 手机清爽直铺；可选前置高保真封面页）。
 */
export function UnifiedPaperDocumentPreview(props: UnifiedPaperDocumentPreviewProps): unknown {
  const extraCls = typeof props.className === 'string' && props.className.trim() !== ''
    ? ' ' + props.className.trim()
    : ''
  const zoom = typeof props.zoom === 'number' && Number.isFinite(props.zoom) && props.zoom > 0
    ? props.zoom
    : 1

  const effectivePadStyle = useMemo<Record<string, string | number>>(
    () => props.padStyle ?? computeDocPadStyle(props.docFormat),
    [props.padStyle, props.docFormat],
  )
  const frontCoverLines = useMemo<CoverPreviewLine[]>(
    () => (Array.isArray(props.frontCoverLines) && props.frontCoverLines.length > 0
      ? (props.frontCoverLines as unknown as CoverPreviewLine[])
      : []),
    [props.frontCoverLines],
  )
  const hasFrontCover = frontCoverLines.length > 0
  const coverFormat = useMemo(
    () => (hasFrontCover ? buildCoverPreviewFormatForOriginal(props.docFormat) : null),
    [hasFrontCover, props.docFormat],
  )

  const sheets = useMemo(
    () => (props.isCompactMobile ? [] : splitPreviewMarkdownToSheets(props.markdown, props.docFormat)),
    [props.isCompactMobile, props.markdown, props.docFormat],
  )

  if (props.isCompactMobile) {
    return h('div', {
      className: 'sw-orig-prev-wrap sw-orig-mob-md' + extraCls,
      ref: props.canvasRef,
    },
      props.headerNode ?? null,
      hasFrontCover
        ? h('div', { className: 'sw-orig-mixed-cover' },
          h(CoverPreview, {
            lines: frontCoverLines,
            fitMode: 'width',
            format: coverFormat,
            readOnlyPreview: true,
          }),
        )
        : null,
      hasFrontCover
        ? h('div', { className: 'sw-be-pagegap is-section' },
          h('div', { className: 'sw-be-pagegap-pill' },
            h('span', { className: 'sw-be-pagegap-lbl' }, '正文开始'),
          ),
        )
        : null,
      h(ArtPreview, {
        text: props.markdown,
        dir: props.dir ?? '',
        rev: props.rev,
        docFormat: props.docFormat,
        onPreview: props.onPreviewImage,
      }),
      props.footerNode ?? null,
    )
  }

  const frontCoverNodes: unknown[] = hasFrontCover
    ? [
      h('div', { key: 'up-front-cover', className: 'sw-orig-mixed-cover' },
        h(CoverPreview, {
          lines: frontCoverLines,
          fitMode: 'width',
          format: coverFormat,
          readOnlyPreview: true,
        }),
      ),
      h('div', { key: 'up-front-body-gap', className: 'sw-be-pagegap is-section' },
        h('div', { className: 'sw-be-pagegap-pill' },
          h('span', { className: 'sw-be-pagegap-lbl' }, '正文开始'),
        ),
      ),
    ]
    : []

  const sheetNodes: unknown[] = []
  for (let si = 0; si < sheets.length; si += 1) {
    const seg = sheets[si]
    if (si > 0) {
      if (seg.divider != null) {
        const divBlk = seg.divider
        const isPb = divBlk.kind === 'pagebreak'
        const gapLabel = isPb
          ? '分页符'
          : (divBlk.orientation === 'landscape'
            ? '分节 · 切换横向 (' + seg.paperSize + ' 横)'
            : '分节 · 切换纵向 (' + seg.paperSize + ' 纵)')
        sheetNodes.push(
          h('div', {
            key: 'upgap-' + divBlk.id + '-' + String(si),
            className: 'sw-be-pagegap' + (isPb ? '' : ' is-section'),
          },
            h('div', { className: 'sw-be-pagegap-pill' },
              h('span', { className: 'sw-be-pagegap-lbl' }, gapLabel),
            ),
          ),
        )
      } else {
        const autoLabel = seg.standaloneImage === true
          ? '自动分页 · ' + (seg.ruleLabel ?? '独立分页')
          : '自动恢复 · ' + (seg.paperSize === 'A3' ? 'A3 ' : 'A4 ') + (seg.orientation === 'landscape' ? '横向' : '纵向')
        sheetNodes.push(
          h('div', {
            key: 'upgap-auto-' + String(si),
            className: 'sw-be-pagegap is-auto-rule' + (seg.standaloneImage === true ? ' is-section' : ''),
          },
            h('div', { className: 'sw-be-pagegap-pill' },
              h('span', { className: 'sw-be-pagegap-lbl' }, autoLabel),
            ),
          ),
        )
      }
    }

    sheetNodes.push(
      h('div', {
        key: 'upsheet-' + String(si),
        className: a4PaperClassName('sw-be-sheet', {
          paperSize: seg.paperSize,
          landscape: seg.orientation === 'landscape',
          standaloneImage: seg.standaloneImage === true,
        }),
        style: effectivePadStyle,
      },
        seg.standaloneImage === true && seg.ruleLabel != null
          ? h('div', { className: 'sw-be-sheet-badge' }, seg.ruleLabel)
          : null,
        h(ArtPreview, {
          text: seg.markdown,
          dir: props.dir ?? '',
          rev: props.rev,
          docFormat: props.docFormat,
          density: 'paper',
          onPreview: props.onPreviewImage,
        }),
        si === sheets.length - 1 ? (props.footerNode ?? null) : null,
      ),
    )
  }

  return h('div', {
    className: 'sw-edpane-prev is-paper-canvas sw-orig-paper-canvas' + extraCls,
    ref: props.canvasRef,
  },
    props.headerNode ?? null,
    h('div', {
      className: 'sw-be-sheets standalone',
      style: zoom !== 1 ? { zoom } : undefined,
    }, ...frontCoverNodes, ...sheetNodes),
  )
}
