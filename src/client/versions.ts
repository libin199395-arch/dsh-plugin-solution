/**
 * 内容版本中心（v0.29.0 B0/B1）：节点版本 + 合稿版本。
 *
 * 设计口径（docs/导入方案与合稿版本-设计.md §3）：
 *  - 节点版本：全项目总览 → 选节点 → 版本链 → 查看 / 任选两版红字对比 / 回滚（回滚=新版本）；
 *  - 合稿版本：每次合稿成功一版整册快照 → 看正文 / 两版对比 / 组成变化 / 重出 / 整册回退。
 *
 * 本页是 Work 的整页视图（不是 Sheet 弹层）：窄侧栏下自动退化成上下布局。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import {
  hasDshmFileLocationBridge,
  hasDshmFilePreviewBridge,
  invokeDshmFileLocation,
  invokeDshmFilePreview,
  isMobileOrTabletShareEnv,
  joinClientPath,
} from './dshm-file.js'
import { resolveCompareVersionChange } from './workbench-history.js'
export { resolveCompareVersionChange } from './workbench-history.js'
import {
  compareRichRuns,
  compareTexts,
  diffSegments,
  extractBlockFmtDiff,
  type RedlineBlock,
  type RedlineResult,
  type RedlineStats,
  type RichDiffRun,
} from './redline.js'
import {
  ArtPreview,
  contentMediaUrl,
  localizeInfoList,
  splitPipeRow,
} from './mdview.js'
import {
  parseInlineRichRuns,
} from './doc-render.js'
import { ArtifactEditModal } from './artifact-edit.js'
import { AlertBanner, HScrollBar, ImageLightbox, InfoHelpButton, UiIcon, useMobileNarrow, type Mod } from './ui-shared.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { VersionDiffModalHeader, useMediaQueryMatch } from './version-diff-header.js'
import { computeTreeHeadingNumbers, formatTreeHeadingNum, isPreludeHeadingItem, orderedModChildren } from '../headingnum.js'
import {
  computeModTreeFoldState, getModTreeFoldLabels, stepCollapseModTree, stepExpandModTree,
  type ModTreeFoldNode,
} from './work-tree.js'
import { pushRecentVersionNote } from './version-note.js'
import {
  buildCompareVersionOptions,
  buildVersionMediaSha1Map,
  createVersionImageResolver,
  findUnarchivedImageRels,
  fmtVersionAt as fmtAt,
  fmtVersionBytes as fmtBytes,
  hasImageMediaSha1Diff,
  ImageCompareLightbox,
  isPreviewableImageOutput,
  renderFullscreenSvgIcon,
  versionOutcomeText as outcomeText,
  VersionSvgComparePanel,
  VersionSvgPreview,
  type ImageComparePair,
  type VersionMediaSnapItem,
} from './version-svg-preview.js'
import {
  COVER_VERSION_UNIT_ID,
  VersionCoverComparePanel,
  VersionCoverPreviewPanel,
  resolveCoverComparePair,
} from './version-cover-preview.js'
import type { DocFormatRecord } from '../formatlib.js'
import { splitPendingTips } from '../pendingtips.js'
import { isTableSeparatorCells } from '../tablemerge.js'

interface NodeStat {
  id: string
  title: string
  parent: string | null
  parentTitle: string
  status: string
  confirmed: boolean
  hasOutput: boolean
  form?: boolean
  isCover?: boolean
  current: number
  confirmedVersion: number | null
  count: number
  bytes: number
  lastAt: string
  lastOutcome: string
  lastNote?: string
  notes?: string[]
}

interface Overview {
  ok?: boolean
  error?: string
  nodes?: NodeStat[]
  totalVersions?: number
  totalBytes?: number
  errors?: string[]
}

interface VersionRow { n: number; sha1: string; bytes: number; at: string; attempt: number; outcome: string; note?: string; coverId?: string; coverName?: string; assetCount?: number; mediaSnapshots?: VersionMediaSnapItem[] }
interface VersionList { ok?: boolean; error?: string; output?: string; isFile?: boolean; isForm?: boolean; isCover?: boolean; current?: number; confirmed?: number | null; versions?: VersionRow[] }
interface TextResp { ok?: boolean; error?: string; text?: string; n?: number }

export interface VersionsPageProps {
  dir: string
  toast: (s: string) => void
  onBack: () => void
  /** 可选：项目章节目录树（传入时左栏按章节目录树渲染，缺省回退平铺列表） */
  mods?: Mod[]
  /** 可选：章节与节点层级编号（tree 用于左侧目录树，detail 用于中间标题行） */
  headingNums?: { tree?: Record<string, string>; detail?: Record<string, string> }
  /** 可选：打开时自动定位并选中的节点 ID（如从节点详情页「版本管理」进入） */
  initialNodeId?: string
  /** 可选：回滚或右侧直接编辑归档新版本后通知外层刷新主看板与节点正文 */
  onContentChanged?: () => void
  /** 可选：外部透传的当前项目生效格式（缺省自动按 dir 加载并监听格式切换） */
  docFormat?: DocFormatRecord | null
  /** 可选：桌面端全屏态（与导入方案一致） */
  fullscreen?: boolean
  /** 可选：切换桌面端全屏态 */
  onToggleFullscreen?: () => void
}

const VERSIONS_FULLSCREEN_KEY = 'sw-versions-fullscreen'

/** 读取版本管理桌面全屏偏好（与导入方案一致） */
export function readVersionsFullscreenPref(storage?: { getItem(k: string): string | null } | null): boolean {
  try {
    const s = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
    return s?.getItem(VERSIONS_FULLSCREEN_KEY) === '1'
  } catch {
    return false
  }
}

/** 写入版本管理桌面全屏偏好 */
export function writeVersionsFullscreenPref(
  on: boolean,
  storage?: { setItem(k: string, v: string): void; removeItem(k: string): void } | null,
): void {
  try {
    const s = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
    if (s == null) return
    if (on) s.setItem(VERSIONS_FULLSCREEN_KEY, '1')
    else s.removeItem(VERSIONS_FULLSCREEN_KEY)
  } catch { /* 隐私模式忽略 */ }
}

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
  /** 当前项目生效格式（缺省且传了 dir 时自动通过 doc-render.loadEffectiveFormat 加载） */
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
  /** 右侧直接编辑保存成功后的回调 */
  onRightSaved?: (res: { text: string; n?: number; unchanged?: boolean }) => void
  /** 右侧内嵌 SVG 编辑保存成功后的回调（用于刷新节点版本号与版本列表） */
  onMediaSaved?: () => void
  /** 右侧未保存编辑状态变化回调（向上同步 editingRight && dirty） */
  onDirtyChange?: (dirty: boolean) => void
  /** 命令式防呆拦截句柄：供外层弹窗的遮罩点击 / Esc / 版本切换统一走未保存确认 */
  guardRef?: { current: { requestClose: () => void; requestSwitch: (run: () => void) => void; isDirty: () => boolean } | null }
  /** 紧凑单行弹窗标题栏：传入后将标题、差异统计与操作按钮合一，省去独立顶栏 */
  modalHeader?: { title: unknown; sub?: unknown; onClose: () => void; fullscreen?: boolean; onToggleFullscreen?: () => void }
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
  /** 可选：历史旧版缺少插图快照时的温和诚实提示 */
  mediaNotice?: string
}

type ParsedDiffLine =
  | { kind: 'h'; level: number; body: string }
  | { kind: 'caption'; tag: '表' | '图'; body: string }
  | { kind: 'image'; alt: string; path: string }
  | { kind: 'table-sep' }
  | { kind: 'table-row'; cells: string[] }
  | { kind: 'p'; body: string }

function parseDiffLine(line: string): ParsedDiffLine {
  const clean = extractBlockFmtDiff(line, '').leftBody
  const t = clean.trim()
  const im = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(t)
  if (im != null) return { kind: 'image', alt: im[1], path: im[2] }
  const cap = /^[【〖](表|图)[】〗]([\s\S]*?)[【〖][\/／]\1[】〗]$/.exec(t)
  if (cap != null) return { kind: 'caption', tag: cap[1] as '表' | '图', body: cap[2].trim() }
  const hm = /^(#{1,6})\s+(.+?)\s*#*$/.exec(t)
  if (hm != null) return { kind: 'h', level: hm[1].length, body: hm[2] }
  if (t.includes('|') && (t.startsWith('|') || t.endsWith('|') || t.split('|').length >= 3)) {
    const cells = splitPipeRow(t)
    if (cells.length >= 2 && isTableSeparatorCells(cells)) return { kind: 'table-sep' }
    if (cells.length >= 2) return { kind: 'table-row', cells }
  }
  return { kind: 'p', body: clean }
}

function blockKindLabel(parsed: ParsedDiffLine): string {
  if (parsed.kind === 'h') {
    const cn = ['', '一级标题', '二级标题', '三级标题', '四级标题', '五级标题', '六级标题']
    return cn[Math.min(6, Math.max(1, parsed.level))] ?? ('标题 ' + String(parsed.level))
  }
  if (parsed.kind === 'caption') return parsed.tag + '注'
  if (parsed.kind === 'image') return '图片'
  if (parsed.kind === 'table-row') return '表格'
  return '正文'
}

function renderRichDiffRuns(runs: RichDiffRun[], keyPrefix: string): unknown {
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

function diffLineKindClass(parsed: ParsedDiffLine): string {
  if (parsed.kind === 'h') return 'is-h is-h' + String(Math.min(6, parsed.level))
  return 'is-' + parsed.kind
}

function renderSingleRenderedLine(
  parsed: ParsedDiffLine,
  diffMode: 'same' | 'del' | 'ins',
  dir: string | undefined,
  keyPrefix: string,
  resolveImg?: (rel: string) => string,
  onPreviewImage?: (src: string) => void,
  imgTitle?: string,
): unknown {
  if (parsed.kind === 'image') {
    const src = dir != null && dir !== ''
      ? (resolveImg != null ? resolveImg(parsed.path) : contentMediaUrl(dir, parsed.path))
      : ''
    return h('div', { className: 'sw-rl-imgbox' },
      src !== ''
        ? h('img', {
          className: 'sw-rl-img',
          src,
          alt: parsed.alt,
          loading: 'lazy',
          title: onPreviewImage != null ? (imgTitle ?? '点击放大查看原图') : undefined,
          style: onPreviewImage != null ? { cursor: 'zoom-in' } : undefined,
          onClick: onPreviewImage != null ? () => onPreviewImage(src) : undefined,
        })
        : null,
      h('span', { className: 'sw-rl-imgcap' }, (parsed.alt !== '' ? parsed.alt : parsed.path)),
    )
  }
  if (parsed.kind === 'table-row') {
    return h('div', {
      className: 'sw-rl-tblrow',
      style: { gridTemplateColumns: 'repeat(' + String(parsed.cells.length) + ', minmax(0, 1fr))' },
    },
      parsed.cells.map((cell, ci) => {
        const runs = parseInlineRichRuns(cell).map((r) => ({ ...r, diff: diffMode }))
        return h('div', {
          className: 'sw-rl-tblcell',
          key: keyPrefix + '-c' + String(ci),
        }, renderRichDiffRuns(runs, keyPrefix + '-c' + String(ci)))
      }),
    )
  }
  const body = parsed.kind === 'table-sep' ? '' : parsed.body
  const runs = parseInlineRichRuns(body).map((r) => ({ ...r, diff: diffMode }))
  return renderRichDiffRuns(runs, keyPrefix)
}

type PreparedDiffItem =
  | { kind: 'same'; key: string; lp: ParsedDiffLine; rp: ParsedDiffLine }
  | { kind: 'del'; key: string; diffIdx: number; lp: ParsedDiffLine }
  | { kind: 'ins'; key: string; diffIdx: number; rp: ParsedDiffLine }
  | {
    kind: 'replace-table'
    key: string
    diffIdx: number
    colCount: number
    leftCells: RichDiffRun[][]
    rightCells: RichDiffRun[][]
    fmtDesc: string
  }
  | {
    kind: 'replace-rich'
    key: string
    diffIdx: number
    lp: ParsedDiffLine
    rp: ParsedDiffLine
    leftRuns: RichDiffRun[]
    rightRuns: RichDiffRun[]
    kindChanged: boolean
    kindDesc: string
    fmtDesc: string
  }
  | {
    kind: 'replace-fallback'
    key: string
    diffIdx: number
    lp: ParsedDiffLine | null
    rp: ParsedDiffLine | null
    fmtDesc: string
  }

/** 左右两列渲染对照视图：红/蓝差异高亮，支持呼出全站唯一 `ArtifactEditModal` 编辑当前最新版本并归档刷新 */
export function RedlineView(props: RedlineViewProps): unknown {
  const canEdit = props.canEditRight === true && props.dir != null && props.dir !== '' && props.nodeId != null && props.nodeId !== ''
  const [showSame, setShowSame] = useState(true)
  const [editModalOpen, setEditModalOpen] = useState(false)
  const [activeDiffIdx, setActiveDiffIdx] = useState(-1)
  const bodyRef = useRef<HTMLDivElement | null>(null)

  // 切换版本或关闭可编辑资格时收起编辑弹窗
  useEffect(() => {
    setEditModalOpen(false)
  }, [props.rightLabel, props.nodeId, canEdit])

  useEffect(() => {
    setActiveDiffIdx(-1)
  }, [props.left, props.right])

  const res = useMemo<RedlineResult>(() => compareTexts(props.left, props.right), [props.left, props.right])

  // 在渲染与顶部统计前做最终真实差异校核：仅保留文字增删 / 行内样式 / 块类型变化 / 块级样式变化，确保统计与界面高亮 100% 严格一致
  const prepared = useMemo(() => {
    const items: PreparedDiffItem[] = []
    const nextStats: RedlineStats = {
      changed: 0,
      removed: 0,
      added: 0,
      replaced: 0,
      same: 0,
      approximate: res.stats.approximate,
    }
    let diffCount = 0

    res.blocks.forEach((blk: RedlineBlock, i: number) => {
      if (blk.kind === 'same') {
        const len = Math.max(blk.left.length, blk.right.length, 1)
        let blockSame = 0
        let blockReplaced = 0
        for (let k = 0; k < len; k += 1) {
          const lp = parseDiffLine(blk.left[k] ?? '')
          const rp = parseDiffLine(blk.right[k] ?? '')
          if (lp.kind === 'table-sep' && rp.kind === 'table-sep') continue
          if (lp.kind === 'image' && rp.kind === 'image' && hasImageMediaSha1Diff(lp.path, props.leftMediaSha1Map, props.rightMediaSha1Map)) {
            items.push({ kind: 'replace-fallback', key: 'imgchg-' + String(i) + '-' + String(k), diffIdx: diffCount, lp, rp, fmtDesc: '图像内容已更新' })
            diffCount += 1
            blockReplaced += 1
          } else {
            items.push({ kind: 'same', key: 'sm-' + String(i) + '-' + String(k), lp, rp })
            blockSame += 1
          }
        }
        if (blockReplaced > 0) {
          nextStats.replaced += blockReplaced
          nextStats.changed += blockReplaced
        }
        if (blockSame > 0) nextStats.same += 1
        return
      }
      if (blk.kind === 'del') {
        let blockRows = 0
        blk.left.forEach((p, k) => {
          const lp = parseDiffLine(p)
          if (lp.kind === 'table-sep') return
          items.push({ kind: 'del', key: 'dl-' + String(i) + '-' + String(k), diffIdx: diffCount, lp })
          diffCount += 1
          blockRows += 1
        })
        if (blockRows > 0) {
          nextStats.removed += blockRows
          nextStats.changed += 1
        }
        return
      }
      if (blk.kind === 'ins') {
        let blockRows = 0
        blk.right.forEach((p, k) => {
          const rp = parseDiffLine(p)
          if (rp.kind === 'table-sep') return
          items.push({ kind: 'ins', key: 'in-' + String(i) + '-' + String(k), diffIdx: diffCount, rp })
          diffCount += 1
          blockRows += 1
        })
        if (blockRows > 0) {
          nextStats.added += blockRows
          nextStats.changed += 1
        }
        return
      }
      // replace
      const len = Math.max(blk.left.length, blk.right.length, 1)
      let replacedRows = 0
      let sameRows = 0
      for (let k = 0; k < len; k += 1) {
        const lt = blk.left[k]
        const rt = blk.right[k]
        const lp = lt != null ? parseDiffLine(lt) : null
        const rp = rt != null ? parseDiffLine(rt) : null
        if (lp?.kind === 'table-sep' && rp?.kind === 'table-sep') continue
        const fmtDesc = lt != null && rt != null ? extractBlockFmtDiff(lt, rt).fmtDesc : ''

        if (lp != null && rp != null && lp.kind === 'table-row' && rp.kind === 'table-row') {
          const colCount = Math.max(lp.cells.length, rp.cells.length)
          const leftCells: RichDiffRun[][] = []
          const rightCells: RichDiffRun[][] = []
          let hasCellDiff = lp.cells.length !== rp.cells.length
          for (let ci = 0; ci < colCount; ci += 1) {
            const lc = lp.cells[ci] ?? ''
            const rc = rp.cells[ci] ?? ''
            const lRuns = parseInlineRichRuns(lc)
            const rRuns = parseInlineRichRuns(rc)
            const lClean = lRuns.map((x) => x.text).join('')
            const rClean = rRuns.map((x) => x.text).join('')
            const segs = diffSegments(lClean, rClean)
            const cmpRuns = compareRichRuns(lRuns, rRuns, segs)
            if (segs.some((s) => s.kind !== 'same') || cmpRuns.hasFormatDiff) hasCellDiff = true
            leftCells.push(cmpRuns.left)
            rightCells.push(cmpRuns.right)
          }
          if (!hasCellDiff && fmtDesc === '') {
            items.push({ kind: 'same', key: 'sm-' + String(i) + '-' + String(k), lp, rp })
            sameRows += 1
          } else {
            items.push({
              kind: 'replace-table',
              key: 'rp-' + String(i) + '-' + String(k),
              diffIdx: diffCount,
              colCount,
              leftCells,
              rightCells,
              fmtDesc,
            })
            diffCount += 1
            replacedRows += 1
          }
          continue
        }

        if (
          lp != null && rp != null &&
          lp.kind !== 'image' && rp.kind !== 'image' &&
          lp.kind !== 'table-row' && rp.kind !== 'table-row' &&
          lp.kind !== 'table-sep' && rp.kind !== 'table-sep'
        ) {
          const lRuns = parseInlineRichRuns(lp.body)
          const rRuns = parseInlineRichRuns(rp.body)
          const lClean = lRuns.map((x) => x.text).join('')
          const rClean = rRuns.map((x) => x.text).join('')
          const segs = diffSegments(lClean, rClean)
          const cmpRuns = compareRichRuns(lRuns, rRuns, segs)
          const hasTextDiff = segs.some((s) => s.kind !== 'same')
          const kindChanged = lp.kind !== rp.kind || (lp.kind === 'h' && rp.kind === 'h' && lp.level !== rp.level)
          const hasRealDiff = hasTextDiff || cmpRuns.hasFormatDiff || kindChanged || fmtDesc !== ''
          if (!hasRealDiff) {
            items.push({ kind: 'same', key: 'sm-' + String(i) + '-' + String(k), lp, rp })
            sameRows += 1
          } else {
            const kindDesc = kindChanged ? ('格式变更：' + blockKindLabel(lp) + ' → ' + blockKindLabel(rp)) : ''
            items.push({
              kind: 'replace-rich',
              key: 'rp-' + String(i) + '-' + String(k),
              diffIdx: diffCount,
              lp,
              rp,
              leftRuns: cmpRuns.left,
              rightRuns: cmpRuns.right,
              kindChanged,
              kindDesc,
              fmtDesc,
            })
            diffCount += 1
            replacedRows += 1
          }
          continue
        }

        const imgMediaChanged = lp != null && rp != null && lp.kind === 'image' && rp.kind === 'image'
          && hasImageMediaSha1Diff(lp.path, props.leftMediaSha1Map, props.rightMediaSha1Map)
        if (lp != null && rp != null && lp.kind === 'image' && rp.kind === 'image' && lp.path === rp.path && lp.alt === rp.alt && fmtDesc === '' && !imgMediaChanged) {
          items.push({ kind: 'same', key: 'sm-' + String(i) + '-' + String(k), lp, rp })
          sameRows += 1
          continue
        }

        items.push({
          kind: 'replace-fallback',
          key: 'rp-' + String(i) + '-' + String(k),
          diffIdx: diffCount,
          lp,
          rp,
          fmtDesc: imgMediaChanged ? (fmtDesc !== '' ? fmtDesc + ' · 图像内容已更新' : '图像内容已更新') : fmtDesc,
        })
        diffCount += 1
        replacedRows += 1
      }
      if (replacedRows > 0) {
        nextStats.replaced += replacedRows
        nextStats.changed += 1
      } else if (sameRows > 0) {
        nextStats.same += sameRows
      }
    })

    return { items, stats: nextStats, diffCount }
  }, [res, props.leftMediaSha1Map, props.rightMediaSha1Map])

  const stats = prepared.stats
  const diffCount = prepared.diffCount
  const summary = stats.changed === 0
    ? '两版内容一致'
    : '+' + String(stats.added) + ' 段新增 · −' + String(stats.removed) + ' 段删除 · ' + String(stats.replaced) + ' 段修改 · ' + String(stats.same) + ' 段未变'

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
      scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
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
        rows.push(h('div', { className: 'sw-rl-row', key: item.key },
          h('div', {
            className: 'sw-rl-cell left same ' + diffLineKindClass(item.lp),
          }, renderSingleRenderedLine(item.lp, 'same', props.dir, item.key + '-l', props.leftResolveImageSrc, imgAct.onClick, imgAct.tip)),
          h('div', {
            className: 'sw-rl-cell right same ' + diffLineKindClass(item.rp),
          }, renderSingleRenderedLine(item.rp, 'same', props.dir, item.key + '-r', props.rightResolveImageSrc, imgAct.onClick, imgAct.tip)),
        ))
      }
      return
    }
    flushSame(idx)
    const activeCls = activeDiffIdx === item.diffIdx ? ' is-jump-active' : ''
    const diffAttr = String(item.diffIdx)

    if (item.kind === 'del') {
      rows.push(h('div', { className: 'sw-rl-row', key: item.key },
        h('div', {
          className: 'sw-rl-cell left del ' + diffLineKindClass(item.lp) + activeCls,
          'data-diff-idx': diffAttr,
        }, renderSingleRenderedLine(item.lp, 'del', props.dir, item.key, props.leftResolveImageSrc, props.onPreviewImage)),
        h('div', {
          className: 'sw-rl-cell right empty' + activeCls,
          'data-diff-idx': diffAttr,
          'aria-hidden': 'true',
        }),
      ))
      return
    }
    if (item.kind === 'ins') {
      rows.push(h('div', { className: 'sw-rl-row', key: item.key },
        h('div', {
          className: 'sw-rl-cell left empty' + activeCls,
          'data-diff-idx': diffAttr,
          'aria-hidden': 'true',
        }),
        h('div', {
          className: 'sw-rl-cell right ins ' + diffLineKindClass(item.rp) + activeCls,
          'data-diff-idx': diffAttr,
        }, renderSingleRenderedLine(item.rp, 'ins', props.dir, item.key, props.rightResolveImageSrc, props.onPreviewImage)),
      ))
      return
    }
    if (item.kind === 'replace-table') {
      const gridStyle = { gridTemplateColumns: 'repeat(' + String(item.colCount) + ', minmax(0, 1fr))' }
      const fmtBar = item.fmtDesc !== ''
        ? h('div', { className: 'sw-rl-fmt-bar' }, h('span', { className: 'sw-rl-fmt-tag', title: item.fmtDesc }, item.fmtDesc))
        : null
      rows.push(h('div', { className: 'sw-rl-row', key: item.key },
        h('div', {
          className: 'sw-rl-cell left rep-l is-table-row' + (item.fmtDesc !== '' ? ' has-fmt-chg' : '') + activeCls,
          'data-diff-idx': diffAttr,
        },
          fmtBar,
          h('div', { className: 'sw-rl-tblrow', style: gridStyle },
            item.leftCells.map((runs, ci) => h('div', {
              className: 'sw-rl-tblcell',
              key: 'ltc-' + String(ci),
            }, renderRichDiffRuns(runs, item.key + '-lc-' + String(ci)))),
          ),
        ),
        h('div', {
          className: 'sw-rl-cell right rep-r is-table-row' + (item.fmtDesc !== '' ? ' has-fmt-chg' : '') + activeCls,
          'data-diff-idx': diffAttr,
        },
          fmtBar,
          h('div', { className: 'sw-rl-tblrow', style: gridStyle },
            item.rightCells.map((runs, ci) => h('div', {
              className: 'sw-rl-tblcell',
              key: 'rtc-' + String(ci),
            }, renderRichDiffRuns(runs, item.key + '-rc-' + String(ci)))),
          ),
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
          leftTopTag,
          renderRichDiffRuns(item.leftRuns, item.key + '-l'),
        ),
        h('div', {
          className: 'sw-rl-cell right rep-r ' + diffLineKindClass(item.rp) + (hasFmt ? ' has-fmt-chg' : '') + activeCls,
          'data-diff-idx': diffAttr,
        },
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
    rows.push(h('div', { className: 'sw-rl-row', key: item.key },
      item.lp != null
        ? h('div', {
          className: 'sw-rl-cell left rep-l ' + diffLineKindClass(item.lp) + (item.fmtDesc !== '' ? ' has-fmt-chg' : '') + activeCls,
          'data-diff-idx': diffAttr,
        },
          fmtBar,
          renderSingleRenderedLine(item.lp, 'del', props.dir, item.key + '-lf', props.leftResolveImageSrc, fbImgAct.onClick, fbImgAct.tip),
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
          renderSingleRenderedLine(item.rp, 'ins', props.dir, item.key + '-rf', props.rightResolveImageSrc, fbImgAct.onClick, fbImgAct.tip),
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
      onClick: () => setEditModalOpen(true),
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
    props.mediaNotice != null && props.mediaNotice !== ''
      ? h(AlertBanner, { tone: 'info' }, props.mediaNotice)
      : null,
    h('div', { className: 'sw-rl-body rendered', ref: bodyRef },
      (() => {
        const hasPickers = props.versionOptions != null && props.versionOptions.length > 0
          && props.leftVersion != null && props.rightVersion != null
        const resolvedLeftHead = props.leftHeadExtra ?? (hasPickers
          ? h('div', { className: 'sw-rl-head-pick' },
            h('span', { className: 'sw-rl-head-lbl' }, '基准'),
            h('select', {
              className: 'sw-cmp-sel',
              'aria-label': '基准版（左列）',
              disabled: props.compareBusy === true,
              value: String(props.leftVersion),
              onChange: (e: { target: { value: string } }) => {
                const n = Number(e.target.value)
                if (Number.isFinite(n) && n > 0 && props.onChangeLeft != null) props.onChangeLeft(n)
              },
            }, props.versionOptions!.map((opt) => h('option', { key: 'l-' + String(opt.n), value: String(opt.n) }, opt.label))),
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
            h('select', {
              className: 'sw-cmp-sel',
              'aria-label': '对比版（右列）',
              disabled: props.compareBusy === true,
              value: String(props.rightVersion),
              onChange: (e: { target: { value: string } }) => {
                const n = Number(e.target.value)
                if (Number.isFinite(n) && n > 0 && props.onChangeRight != null) props.onChangeRight(n)
              },
            }, props.versionOptions!.map((opt) => h('option', { key: 'r-' + String(opt.n), value: String(opt.n) }, opt.label))),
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
        title: '编辑生成内容',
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

interface MergeRow {
  n: number
  at: string
  mergedSha1: string
  mergedBytes: number
  docxBytes: number
  docxName: string
  nodeCount: number
  warnings: string[]
  nodes: Array<{ id: string; n: number; sha1: string }>
  /** 与哪一版内容相同（合稿正文 sha1 相同） */
  sameAs?: number
}

const SHORT_LANDSCAPE_MQ = '(max-width: 960px) and (max-height: 520px)'

export function VersionsPage(props: VersionsPageProps): unknown {
  const isMobile = useMobileNarrow(768)
  const isShortLandscape = useMediaQueryMatch(SHORT_LANDSCAPE_MQ)
  const isCompactMobile = isMobile || isShortLandscape
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>(() => ((props.initialNodeId ?? '').trim() !== '' ? 'detail' : 'list'))
  const [tab, setTab] = useState<'nodes' | 'merge'>('nodes')
  const [ov, setOv] = useState<Overview | null>(null)
  const [ovErr, setOvErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<'all' | 'multi'>('all')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [sel, setSel] = useState(() => (props.initialNodeId ?? '').trim())
  const [detail, setDetail] = useState<VersionList | null>(null)
  const [detailErr, setDetailErr] = useState('')
  const [selectedVerN, setSelectedVerN] = useState<number>(0)
  const [reading, setReading] = useState<{ n: number; text: string } | null>(null)
  const [readLoading, setReadLoading] = useState(false)
  const [artZoom, setArtZoom] = useState('')
  const [cmpImgPair, setCmpImgPair] = useState<ImageComparePair | null>(null)
  const readSeqRef = useRef(0)
  /** 遮罩点击防护：从弹层里拖选到遮罩上松手不能关（同 Sheet 的 R11 口径） */
  const maskDown = useRef(false)
  const cmpGuardRef = useRef<{ requestClose: () => void; requestSwitch: (run: () => void) => void; isDirty: () => boolean } | null>(null)
  const requestCloseCmp = (): void => {
    if (cmpGuardRef.current != null) {
      cmpGuardRef.current.requestClose()
      return
    }
    setCmpOpen(false)
  }
  const [cmpOpen, setCmpOpen] = useState(false)
  const [cmpFullscreen, setCmpFullscreen] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('sw-diff-fullscreen') === '1' } catch { return false }
  })
  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('sw-diff-fullscreen', cmpFullscreen ? '1' : '0') } catch { /* ignore */ }
  }, [cmpFullscreen])
  const [cmpA, setCmpA] = useState(0)
  const [cmpB, setCmpB] = useState(0)
  const [cmpText, setCmpText] = useState<{ a: string; b: string } | null>(null)
  const [cmpErr, setCmpErr] = useState('')
  const [cmpBusy, setCmpBusy] = useState(false)
  const [confirmN, setConfirmN] = useState(0)
  const [restoreNote, setRestoreNote] = useState('')
  const [noteEditN, setNoteEditN] = useState<number | null>(null)
  const [noteEditVal, setNoteEditVal] = useState('')
  const [noteEditBusy, setNoteEditBusy] = useState(false)
  const [openingVer, setOpeningVer] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  /** 版本正文缓存：n → text（对比/查看共用，避免来回请求） */
  const textCache = useRef<Map<number, string>>(new Map())

  const isTransientFetchErr = (msg: string): boolean => /failed to fetch|networkerror|load failed|fetch failed/i.test(msg)
  const formatOverviewErr = (msg: string): string => (
    isTransientFetchErr(msg) ? '无法连接本地服务，请稍后重试或刷新窗口' : msg
  )

  const loadOv = async (): Promise<void> => {
    setLoading(true); setOvErr('')
    const url = API + '/versions/overview?dialog=' + encodeURIComponent(props.dir)
    try {
      let j: Overview
      try {
        j = await apiGet<Overview>(url)
      } catch (firstErr) {
        const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr)
        if (!isTransientFetchErr(firstMsg)) throw firstErr
        // 瞬时网络抖动（如 Failed to fetch）自动静默重试 1 次
        await new Promise<void>((resolve) => { setTimeout(resolve, 450) })
        j = await apiGet<Overview>(url)
      }
      if (j.ok !== true) { setOvErr(String(j.error ?? '请求失败')); return }
      setOv(j)
      setSel((cur) => {
        const list = j.nodes ?? []
        const initId = (props.initialNodeId ?? '').trim()
        if (cur !== '' && list.some((x) => x.id === cur)) return cur
        if (initId !== '' && list.some((x) => x.id === initId)) return initId
        const first = list.find((x) => x.count > 0) ?? list[0]
        return first?.id ?? ''
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setOvErr(formatOverviewErr(msg))
    } finally { setLoading(false) }
  }

  useEffect(() => { void loadOv() }, [props.dir])

  useEffect(() => {
    const initId = (props.initialNodeId ?? '').trim()
    if (initId !== '') {
      setTab('nodes')
      setSel(initId)
      setMobilePane('detail')
    }
  }, [props.initialNodeId])

  /** 选中节点 → 拉版本链并自动在右侧内嵌加载最新版本 */
  useEffect(() => {
    if (sel === '') { setDetail(null); setSelectedVerN(0); setReading(null); return }
    let stop = false
    setDetail(null); setDetailErr(''); setSelectedVerN(0); setReading(null); setReadLoading(false)
    setCmpOpen(false); setCmpText(null); setConfirmN(0); setRestoreNote(''); setNoteEditN(null); setNoteEditVal(''); setOpeningVer(null)
    textCache.current = new Map()
    void (async () => {
      try {
        const j = await apiGet<VersionList>(API + '/unit/versions?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel))
        if (stop) return
        if (j.ok !== true) { setDetailErr(String(j.error ?? '读不到版本历史')); return }
        setDetail(j)
        const vs = [...(j.versions ?? [])].sort((a, b) => a.n - b.n)
        if (vs.length >= 2) { setCmpA(vs[vs.length - 2].n); setCmpB(vs[vs.length - 1].n) }
        else if (vs.length === 1) { setCmpA(vs[0].n); setCmpB(vs[0].n) }
        const initN = j.current ?? vs[vs.length - 1]?.n ?? 0
        if (initN > 0) {
          setSelectedVerN(initN)
          if (j.isFile !== true && j.isCover !== true && sel !== COVER_VERSION_UNIT_ID) {
            const seq = ++readSeqRef.current
            setReadLoading(true)
            try {
              const r = await apiGet<TextResp>(API + '/unit/version?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel) + '&n=' + String(initN))
              if (stop || readSeqRef.current !== seq) return
              if (r.ok === true) {
                const txt = String(r.text ?? '')
                textCache.current.set(initN, txt)
                setReading({ n: initN, text: txt })
              } else {
                setErr(String(r.error ?? '读版本失败'))
              }
            } catch (e) {
              if (!stop && readSeqRef.current === seq) setErr(e instanceof Error ? e.message : String(e))
            } finally {
              if (!stop && readSeqRef.current === seq) setReadLoading(false)
            }
          }
        }
      } catch (e) {
        if (!stop) setDetailErr(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => { stop = true }
  }, [sel, props.dir])

  const nodes = ov?.nodes ?? []
  const fallbackNums = useMemo(
    () => (Array.isArray(props.mods) && props.mods.length > 0 ? computeTreeHeadingNumbers(props.mods) : null),
    [props.mods],
  )
  const treeNums = props.headingNums?.tree != null && Object.keys(props.headingNums.tree).length > 0
    ? props.headingNums.tree
    : fallbackNums?.tree
  const detailNums = props.headingNums?.detail != null && Object.keys(props.headingNums.detail).length > 0
    ? props.headingNums.detail
    : fallbackNums?.detail
  const statById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])
  const hasTree = Array.isArray(props.mods) && props.mods.length > 0

  type VcTreeLeaf = NodeStat & { readonly boardOrder?: number }
  type VcTreeMod = {
    id: string
    title: string
    doc?: boolean
    readonly boardOrder?: number
    leaves: VcTreeLeaf[]
    children: VcTreeMod[]
  }

  const shown = useMemo(() => nodes.filter((n) => {
    if (only === 'multi' && n.count < 2) return false
    const k = q.trim().toLowerCase()
    if (k === '') return true
    const num = treeNums?.[n.id] ?? detailNums?.[n.id] ?? ''
    const hay = num + ' ' + n.title + ' ' + n.parentTitle + ' ' + (Array.isArray(n.notes) ? n.notes.join(' ') : '')
    return hay.toLowerCase().includes(k)
  }), [nodes, q, only, treeNums, detailNums])

  const filteredTree = useMemo<VcTreeMod[]>(() => {
    if (!hasTree || props.mods == null) return []
    const k = q.trim().toLowerCase()
    const matchLeaf = (stat: NodeStat, ancMatch: boolean): boolean => {
      if (only === 'multi' && stat.count < 2) return false
      if (k === '' || ancMatch) return true
      const num = treeNums?.[stat.id] ?? detailNums?.[stat.id] ?? ''
      const hay = num + ' ' + stat.title + ' ' + stat.parentTitle + ' ' + (Array.isArray(stat.notes) ? stat.notes.join(' ') : '')
      return hay.toLowerCase().includes(k)
    }
    const walk = (list: Mod[], ancMatch: boolean): VcTreeMod[] => {
      const out: VcTreeMod[] = []
      for (const m of list) {
        const mNum = treeNums?.[m.id] ?? ''
        const mHit = ancMatch || (k !== '' && (mNum + ' ' + m.title).toLowerCase().includes(k))
        const leaves: VcTreeLeaf[] = []
        for (const tn of m.nodes) {
          const st = statById.get(tn.id)
          if (st == null) continue
          if (matchLeaf(st, mHit)) {
            leaves.push(tn.boardOrder != null ? { ...st, boardOrder: tn.boardOrder } : st)
          }
        }
        const children = walk(m.children, mHit)
        if (leaves.length > 0 || children.length > 0) {
          out.push({
            id: m.id,
            title: m.title,
            doc: m.doc,
            ...(m.boardOrder != null ? { boardOrder: m.boardOrder } : {}),
            leaves,
            children,
          })
        }
      }
      return out
    }
    return walk(props.mods, false)
  }, [hasTree, props.mods, q, only, statById, treeNums, detailNums])

  // 选中节点变更时确保其祖先章节处于展开状态
  useEffect(() => {
    if (!hasTree || sel === '' || props.mods == null) return
    const pathIds: string[] = []
    const findAnc = (list: Mod[], acc: string[]): boolean => {
      for (const m of list) {
        const nextAcc = [...acc, m.id]
        if (m.nodes.some((n) => n.id === sel)) {
          pathIds.push(...nextAcc)
          return true
        }
        if (findAnc(m.children, nextAcc)) return true
      }
      return false
    }
    if (findAnc(props.mods, []) && pathIds.length > 0) {
      setCollapsed((prev) => {
        let changed = false
        const next = { ...prev }
        for (const id of pathIds) {
          if (next[id] === true) { next[id] = false; changed = true }
        }
        return changed ? next : prev
      })
    }
  }, [hasTree, sel, props.mods])

  const selStat = nodes.find((n) => n.id === sel) ?? null
  const isCoverNode = sel === COVER_VERSION_UNIT_ID || detail?.isCover === true || selStat?.isCover === true
  const isFormNode = !isCoverNode && (detail?.isForm === true || selStat?.form === true)
  const coverStat = useMemo(() => nodes.find((n) => n.id === COVER_VERSION_UNIT_ID) ?? null, [nodes])
  const coverShown = useMemo(() => {
    if (coverStat == null) return null
    if (only === 'multi' && coverStat.count < 2) return null
    const k = q.trim().toLowerCase()
    if (k === '') return coverStat
    const hay = '文档封面 封面 ' + coverStat.title + ' ' + (Array.isArray(coverStat.notes) ? coverStat.notes.join(' ') : '')
    return hay.toLowerCase().includes(k) ? coverStat : null
  }, [coverStat, only, q])
  const [formLabels, setFormLabels] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!isFormNode || sel === '') { setFormLabels({}); return }
    let alive = true
    void apiGet<{ ok?: boolean; form?: { fields?: Array<{ key?: unknown; label?: unknown }> } }>(
      API + '/unit/form?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel),
    )
      .then((j) => {
        if (!alive) return
        const m: Record<string, string> = {}
        for (const f of j.form?.fields ?? []) {
          if (typeof f.key !== 'string' || f.key === '') continue
          if (typeof f.label !== 'string' || f.label.trim() === '') continue
          m[f.key] = f.label.trim()
        }
        setFormLabels(m)
      })
      .catch(() => { /* 读不到就回退显示变量键，不挡阅读 */ })
    return () => { alive = false }
  }, [isFormNode, props.dir, sel])

  const getText = async (n: number): Promise<string> => {
    const hit = textCache.current.get(n)
    if (hit != null) return hit
    const j = await apiGet<TextResp>(API + '/unit/version?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel) + '&n=' + String(n))
    if (j.ok !== true) throw new Error(String(j.error ?? '读版本失败'))
    const text = String(j.text ?? '')
    textCache.current.set(n, text)
    return text
  }

  const openVersionFile = async (n: number): Promise<void> => {
    if (openingVer != null) return
    setOpeningVer(n); setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; name?: string; path?: string; via?: string; error?: string }>(API + '/unit/version/open', {
        dialog: props.dir, id: sel, n, clientBridge: hasDshmFilePreviewBridge(),
      })
      if (j.ok !== true) { setErr(String(j.error ?? '打开版本文件失败')); return }
      if (j.via === 'dshm-bridge') {
        const r = invokeDshmFilePreview(String(j.path ?? ''))
        if (!r.ok) { setErr(r.error); return }
        props.toast('正在打开系统预览 v' + String(n) + (j.name != null && j.name !== '' ? '：' + j.name : ''))
        return
      }
      props.toast('已用系统程序打开 v' + String(n) + (j.name != null && j.name !== '' ? '：' + j.name : ''))
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally { setOpeningVer(null) }
  }

  const selectVersion = async (n: number): Promise<void> => {
    setSelectedVerN(n)
    setErr('')
    if (detail?.isFile === true || isCoverNode) { setReading(null); return }
    const hit = textCache.current.get(n)
    if (hit != null) {
      setReading({ n, text: hit })
      return
    }
    const seq = ++readSeqRef.current
    setReadLoading(true)
    try {
      const text = await getText(n)
      if (readSeqRef.current !== seq) return
      setReading({ n, text })
    } catch (e) {
      if (readSeqRef.current === seq) setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (readSeqRef.current === seq) setReadLoading(false)
    }
  }

  const isPreviewImageFile = detail?.isFile === true && isPreviewableImageOutput(detail.output)
  const isNonPreviewFile = detail?.isFile === true && !isPreviewImageFile

  const runCompare = async (pair?: { a: number; b: number }): Promise<void> => {
    const aN = pair?.a ?? cmpA
    const bN = pair?.b ?? cmpB
    if (isCoverNode) {
      const resolved = resolveCoverComparePair(detail?.versions ?? [], aN, bN)
      if (resolved == null) return
      setCmpA(resolved.left); setCmpB(resolved.right)
      setCmpErr(''); setCmpText(null); setCmpOpen(true)
      return
    }
    if (aN < 1 || bN < 1) return
    if (pair != null) { setCmpA(aN); setCmpB(bN) }
    if (isPreviewImageFile) {
      setCmpErr(''); setCmpText(null); setCmpOpen(true)
      return
    }
    setCmpBusy(true); setCmpErr('')
    try {
      const [a, b] = await Promise.all([getText(aN), getText(bN)])
      setCmpText({ a, b })
      setCmpOpen(true)
    } catch (e) {
      setCmpErr(e instanceof Error ? e.message : String(e))
    } finally { setCmpBusy(false) }
  }

  const doRestore = async (n: number): Promise<void> => {
    setBusy(true); setErr('')
    try {
      const trimmedNote = restoreNote.trim()
      if (trimmedNote !== '') pushRecentVersionNote(trimmedNote)
      const j = await apiPost<{ ok?: boolean; error?: string; unchanged?: boolean; to?: number }>(API + '/unit/version/restore', {
        dialog: props.dir,
        id: sel,
        n,
        ...(trimmedNote !== '' ? { note: trimmedNote } : {}),
      })
      if (j.ok !== true) { setErr(String(j.error ?? '回滚失败')); return }
      props.toast(j.unchanged === true ? '内容已经是 v' + String(n) + '，无需回滚' : '已回滚到 v' + String(n) + '（并生成一个新版本）')
      setConfirmN(0); setRestoreNote(''); setCmpOpen(false); setCmpText(null)
      textCache.current = new Map()
      props.onContentChanged?.()
      await loadOv()
      // 重新拉当前节点的版本链并自动在右侧切到最新回滚版本
      const r = await apiGet<VersionList>(API + '/unit/versions?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel))
      if (r.ok === true) {
        setDetail(r)
        const nextCur = r.current ?? j.to ?? 0
        if (nextCur > 0) {
          setSelectedVerN(nextCur)
          if (r.isFile !== true && r.isCover !== true && sel !== COVER_VERSION_UNIT_ID) {
            const text = await getText(nextCur)
            setReading({ n: nextCur, text })
          }
        }
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }

  const saveVersionNote = async (n: number): Promise<void> => {
    if (noteEditBusy || sel === '') return
    setNoteEditBusy(true); setErr('')
    try {
      const clean = noteEditVal.trim()
      const j = await apiPost<{ ok?: boolean; n?: number; note?: string; error?: string }>(API + '/unit/version/note', {
        dialog: props.dir,
        id: sel,
        n,
        note: clean,
      })
      if (j.ok !== true) { setErr(String(j.error ?? '保存备注失败')); return }
      const savedNote = typeof j.note === 'string' ? j.note : clean
      if (savedNote !== '') pushRecentVersionNote(savedNote)
      setDetail((prev) => prev == null ? prev : {
        ...prev,
        versions: (prev.versions ?? []).map((row) => (row.n === n ? { ...row, note: savedNote !== '' ? savedNote : undefined } : row)),
      })
      setNoteEditN(null)
      setNoteEditVal('')
      props.toast(savedNote !== '' ? '已更新 v' + String(n) + ' 修改备注' : '已清空 v' + String(n) + ' 修改备注')
      void loadOv()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally { setNoteEditBusy(false) }
  }

  const [merge, setMerge] = useState<MergeRow[] | null>(null)
  const [mergeErr, setMergeErr] = useState('')
  const [msel, setMsel] = useState(0)
  const [mtext, setMtext] = useState<{ n: number; text: string } | null>(null)
  const [mcmp, setMcmp] = useState<{ from: number; to: number; left: string; right: string; nodes: Array<{ id: string; title: string; fromN: number; toN: number; changed: boolean }> } | null>(null)
  const [mcmpNodesOpen, setMcmpNodesOpen] = useState(true)
  const [mBusy, setMBusy] = useState(false)
  const [mErr, setMErr] = useState('')
  const [restoreView, setRestoreView] = useState<{
    n: number; dryRun: boolean
    items: Array<{ id: string; title: string; action: 'write' | 'unchanged' | 'skip'; reason?: string }>
    counts: { write: number; unchanged: number; skip: number }
  } | null>(null)
  const mergeLoaded = useRef(false)

  // Esc：优先关闭图片/对比子弹窗 → 退出全屏 → 关闭版本管理弹窗（与导入方案一致）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      const active = document.activeElement as HTMLElement | null
      if (active != null && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return
      e.preventDefault()
      e.stopPropagation()
      if (cmpImgPair != null) setCmpImgPair(null)
      else if (artZoom !== '') setArtZoom('')
      else if (cmpOpen) requestCloseCmp()
      else if (mcmp != null) setMcmp(null)
      else if (!isCompactMobile && props.fullscreen === true && props.onToggleFullscreen != null) props.onToggleFullscreen()
      else props.onBack()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [cmpImgPair, cmpOpen, mcmp, artZoom, isCompactMobile, props.fullscreen, props.onToggleFullscreen, props.onBack])

  useMobileBackHandler(true, () => props.onBack(), '关闭版本管理', MOBILE_BACK_PRIORITY.MODAL)
  useMobileBackHandler(isCompactMobile && mobilePane === 'detail', () => {
    setMobilePane('list')
    setRestoreView(null)
  }, '返回版本列表', MOBILE_BACK_PRIORITY.MODAL_PANE)
  useMobileBackHandler(cmpOpen, () => requestCloseCmp(), '关闭版本对比', MOBILE_BACK_PRIORITY.SUBMODAL)
  useMobileBackHandler(mcmp != null, () => setMcmp(null), '关闭合稿对比', MOBILE_BACK_PRIORITY.SUBMODAL)
  useMobileBackHandler(cmpImgPair != null, () => setCmpImgPair(null), '关闭图片对比', MOBILE_BACK_PRIORITY.LIGHTBOX)

  const loadMerge = async (): Promise<void> => {
    setMergeErr('')
    try {
      const j = await apiGet<{ ok?: boolean; error?: string; versions?: MergeRow[] }>(API + '/merge/versions?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) { setMergeErr(String(j.error ?? '读不到合稿版本')); setMerge([]); return }
      setMerge(Array.isArray(j.versions) ? j.versions : [])
    } catch (e) {
      setMergeErr(e instanceof Error ? e.message : String(e))
      setMerge([])
    }
  }

  /** 合稿版本：切到该页签时懒加载一次（B1） */
  useEffect(() => {
    if (tab !== 'merge' || mergeLoaded.current) return
    mergeLoaded.current = true
    void loadMerge()
  }, [tab, props.dir])

  const openMergeRead = async (n: number): Promise<void> => {
    setMBusy(true); setMErr('')
    try {
      const j = await apiGet<{ ok?: boolean; error?: string; text?: string }>(API + '/merge/version?dialog=' + encodeURIComponent(props.dir) + '&n=' + String(n))
      if (j.ok !== true) { setMErr(String(j.error ?? '读合稿版本失败')); return }
      setMtext({ n, text: String(j.text ?? '') })
      setMcmp(null)
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) } finally { setMBusy(false) }
  }

  const compareMerge = async (n: number, prev: number): Promise<void> => {
    if (prev < 1) return
    setMBusy(true); setMErr('')
    try {
      const j = await apiGet<{
        ok?: boolean; error?: string; leftText?: string; rightText?: string
        nodeChanges?: Array<{ id: string; title: string; fromN: number; toN: number; changed: boolean }>
      }>(API + '/merge/diff?dialog=' + encodeURIComponent(props.dir) + '&from=' + String(prev) + '&to=' + String(n))
      if (j.ok !== true) { setMErr(String(j.error ?? '对比失败')); return }
      setMcmp({
        from: prev, to: n,
        left: String(j.leftText ?? ''), right: String(j.rightText ?? ''),
        nodes: Array.isArray(j.nodeChanges) ? j.nodeChanges : [],
      })
      setMtext(null)
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) } finally { setMBusy(false) }
  }

  const rebuildMerge = async (n: number): Promise<void> => {
    setMBusy(true); setMErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; name?: string }>(API + '/merge/version/rebuild', { dialog: props.dir, n })
      if (j.ok !== true) { setMErr(String(j.error ?? '重出失败')); return }
      props.toast('已用 v' + String(n) + ' 的快照重出：' + String(j.name ?? ''))
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) } finally { setMBusy(false) }
  }

  const openOutputDir = async (): Promise<void> => {
    setMErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; path?: string; via?: string }>(API + '/unit/open-dir', {
        dialog: props.dir,
        dir: joinClientPath(props.dir, '成果'),
        clientBridge: hasDshmFileLocationBridge(),
      })
      if (j.ok !== true) { setMErr(String(j.error ?? '打不开成果目录')); return }
      if (j.via === 'dshm-bridge') {
        const r = invokeDshmFileLocation(String(j.path ?? ''))
        if (!r.ok) { setMErr(r.error); return }
        props.toast('已在系统文件管理中定位成果目录')
      }
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) }
  }

  /** 整册回退：先 dryRun 看影响面，再二次确认 */
  const previewRestore = async (n: number): Promise<void> => {
    setMBusy(true); setMErr('')
    try {
      const j = await apiPost<{
        ok?: boolean; error?: string
        items?: Array<{ id: string; title: string; action: 'write' | 'unchanged' | 'skip'; reason?: string }>
        counts?: { write: number; unchanged: number; skip: number }
      }>(API + '/merge/version/restore', { dialog: props.dir, n, dryRun: true })
      if (j.ok !== true) { setMErr(String(j.error ?? '预演失败')); return }
      setRestoreView({ n, dryRun: true, items: j.items ?? [], counts: j.counts ?? { write: 0, unchanged: 0, skip: 0 } })
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) } finally { setMBusy(false) }
  }

  const doRestoreMerge = async (n: number): Promise<void> => {
    setMBusy(true); setMErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; counts?: { write: number; unchanged: number; skip: number } }>(
        API + '/merge/version/restore', { dialog: props.dir, n, dryRun: false },
      )
      if (j.ok !== true) { setMErr(String(j.error ?? '回退失败')); return }
      props.toast('已回退到 v' + String(n) + '：写回 ' + String(j.counts?.write ?? 0) + ' 节（各生成新版本并取消确认）')
      setRestoreView(null); setMcmp(null); setMtext(null)
      await loadMerge(); await loadOv()
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) } finally { setMBusy(false) }
  }

  const activeMergeIdx = (merge ?? []).findIndex((m) => m.n === msel)
  const activeMergePrev = activeMergeIdx >= 0 && merge != null && activeMergeIdx < merge.length - 1 ? (merge[activeMergeIdx + 1]?.n ?? 0) : 0
  const mergeTab = isCompactMobile && mobilePane === 'detail'
    ? h('div', { className: 'sw-vc-body sw-mob-single' },
      h('div', { className: 'sw-vc-merge' },
        h('div', { className: 'sw-mob-backbar' },
          h('button', {
            type: 'button',
            className: 'sw-mob-backbtn',
            onClick: () => { setMobilePane('list'); setRestoreView(null) },
          }, '‹ 返回列表'),
          h('span', { className: 'sw-mob-backtitle' }, '合稿 v' + String(msel || '')),
        ),
        h(HScrollBar, { className: 'sw-vc-mobbar', size: 'sub', fadeBg: '#f8fafc', 'aria-label': '合稿版本操作条' },
          merge != null && merge.length > 0
            ? h('select', {
              className: 'sw-input sw-vc-sel',
              'aria-label': '切换合稿版本',
              value: String(msel),
              onChange: (e: { target: { value: string } }) => {
                const nextN = Number(e.target.value)
                if (nextN > 0) { setMsel(nextN); setRestoreView(null); void openMergeRead(nextN) }
              },
            }, merge.map((m) => h('option', { key: m.n, value: String(m.n) }, 'v' + String(m.n) + ' · ' + fmtAt(m.at))))
            : null,
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: mBusy || activeMergePrev < 1,
            onClick: () => { if (activeMergePrev >= 1) void compareMerge(msel, activeMergePrev) },
          }, '对比上一版'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: mBusy || msel < 1,
            onClick: () => { if (msel >= 1) void rebuildMerge(msel) },
          }, '重出 docx'),
          h('button', {
            type: 'button',
            className: 'sw-mini danger',
            disabled: mBusy || msel < 1,
            onClick: () => { if (msel >= 1) void previewRestore(msel) },
          }, '整册回退'),
        ),
        mErr !== '' ? h('div', { className: 'sw-warn', style: { margin: '8px 10px 0' } }, mErr) : null,
        restoreView != null
          ? h('div', { className: 'sw-vc-cmpbox' },
            h('div', { className: 'sw-vc-reader-h' },
              h('b', null, '整册回退预演：v' + String(restoreView.n)),
              h('span', { className: 'sw-hint' }, '会写回 ' + String(restoreView.counts.write) + ' 节 · 没变 ' + String(restoreView.counts.unchanged) + ' 节 · 跳过 ' + String(restoreView.counts.skip) + ' 节'),
              h('span', { className: 'sw-grow' }),
              h('button', { className: 'sw-mini', onClick: () => setRestoreView(null) }, '取消'),
            ),
            h('div', { className: 'sw-vc-restore' },
              h('div', { className: 'sw-hint' }, '回退会逐节写回并各生成一个新版本、取消确认；正在生成中的节会跳过。'),
              ...restoreView.items.filter((x) => x.action !== 'unchanged').slice(0, 120).map((x) => h('div', { className: 'sw-vc-nodechg-row', key: x.id },
                h('span', { className: 'sw-vc-nodechg-t', title: x.id }, x.title || x.id),
                h('span', { className: x.action === 'write' ? 'sw-imp-badge sw-imp-changed' : 'sw-imp-badge' }, x.action === 'write' ? '会写回' : '跳过'),
                x.reason != null ? h('span', { className: 'sw-hint' }, x.reason) : null,
              )),
            ),
            h('div', { className: 'sw-imp-applybar' },
              h('span', { className: 'sw-grow' }),
              h('button', { className: 'sw-mini danger', disabled: mBusy || restoreView.counts.write === 0, onClick: () => { void doRestoreMerge(restoreView.n) } },
                mBusy ? '回退中…' : '确认回退 ' + String(restoreView.counts.write) + ' 节'),
            ),
          )
          : mBusy && mtext == null
            ? h('div', { className: 'sw-vc-empty' }, '正在读取合稿正文…')
            : mtext == null
              ? h('div', { className: 'sw-vc-empty' }, '未读取到合稿正文')
              : h('div', { className: 'sw-vc-reader-b' },
                h(ArtPreview, { text: mtext.text, dir: props.dir, onPreview: setArtZoom })),
      ),
    )
    : h('div', { className: 'sw-vc-body' + (isCompactMobile ? ' sw-mob-single' : '') },
    h('div', { className: 'sw-vc-merge' },
      h('div', { className: 'sw-vc-hero sw-vc-mid-h' },
        h('div', { className: 'sw-vc-hero-t' }, '合稿版本'),
        h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flex: 'none' } },
          isMobileOrTabletShareEnv() ? null : h('button', { type: 'button', className: 'sw-mini', onClick: () => { void openOutputDir() } }, '打开成果目录'),
          h(InfoHelpButton, {
            compact: true,
            title: '合稿版本说明',
            items: [
              '每次合稿成功自动归档一版：包含合稿正文、排版规格、成品 Word 与各节快照。',
              '支持查看正文、两版对照、按历史快照重出 Word 或整册回退。',
            ],
          }),
        ),
      ),
      mergeErr !== '' ? h('div', { className: 'sw-warn', style: { margin: '8px 14px 0' } }, mergeErr) : null,
      mErr !== '' ? h('div', { className: 'sw-warn', style: { margin: '8px 14px 0' } }, mErr) : null,
      merge == null
        ? h('div', { className: 'sw-vc-empty' }, '读取中…')
        : merge.length === 0
          ? h('div', { className: 'sw-vc-empty' }, '还没有合稿版本。下一次合稿成功后会自动记录；存量项目从这一版开始，不追溯。')
          : h('div', { className: 'sw-vc-vlist' },
            merge.map((m, i) => h('div', {
              className: 'sw-vc-vrow' + (msel === m.n ? ' on' : ''),
              key: m.n,
              onClick: () => {
                setMsel(m.n)
                if (isCompactMobile) {
                  void openMergeRead(m.n)
                  setMobilePane('detail')
                }
              },
            },
              h('span', { className: 'sw-vc-vn' }, 'v' + String(m.n)),
              h('span', { className: 'sw-vc-vat' }, fmtAt(m.at)),
              h('span', { className: 'sw-vc-vsize' }, fmtBytes(m.docxBytes)),
              h('span', { className: 'sw-vc-vkind' }, String(m.nodeCount) + ' 节'),
              h('span', { className: 'sw-vc-vbadges' },
                m.warnings.length > 0 ? h('span', { className: 'sw-badge sw-badge-warn', title: m.warnings.join('\n') }, String(m.warnings.length) + ' 提醒') : null,
                m.sameAs != null ? h('span', { className: 'sw-badge' }, '内容同 v' + String(m.sameAs)) : null,
              ),
              h('span', { className: 'sw-grow' }),
              h('span', { className: 'sw-hint', title: m.docxName }, m.docxName),
              !isCompactMobile && msel === m.n
                ? h(HScrollBar, { className: 'sw-vc-mactions-hs', innerClassName: 'sw-vc-mactions', size: 'sub', fadeBg: '#f8faff' },
                  h('button', { className: 'sw-mini', disabled: mBusy, onClick: (e: { stopPropagation?: () => void }) => { e.stopPropagation?.(); void openMergeRead(m.n) } }, '看正文'),
                  h('button', {
                    className: 'sw-mini', disabled: mBusy || i >= merge.length - 1,
                    title: i >= merge.length - 1 ? '这是最早一版，没有更早的可比' : '与上一版对比（红字）',
                    onClick: (e: { stopPropagation?: () => void }) => {
                      e.stopPropagation?.()
                      const prev = merge[i + 1]?.n ?? 0
                      void compareMerge(m.n, prev)
                    },
                  }, '对比上一版'),
                  h('button', { className: 'sw-mini', disabled: mBusy, title: '用这一版的排版规格 + 合稿正文重新生成 docx（不动节点）', onClick: (e: { stopPropagation?: () => void }) => { e.stopPropagation?.(); void rebuildMerge(m.n) } }, '重出 docx'),
                  h('button', { className: 'sw-mini danger', disabled: mBusy, title: '把这一版各节快照写回节点（先预演，再二次确认）', onClick: (e: { stopPropagation?: () => void }) => { e.stopPropagation?.(); void previewRestore(m.n) } }, '整册回退'),
                )
                : null,
            )),
          ),
      restoreView == null ? null : h('div', { className: 'sw-vc-cmpbox' },
        h('div', { className: 'sw-vc-reader-h' },
          h('b', null, '整册回退预演：v' + String(restoreView.n)),
          h('span', { className: 'sw-hint' }, '会写回 ' + String(restoreView.counts.write) + ' 节 · 没变 ' + String(restoreView.counts.unchanged) + ' 节 · 跳过 ' + String(restoreView.counts.skip) + ' 节'),
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-mini', onClick: () => setRestoreView(null) }, '取消'),
        ),
        h('div', { className: 'sw-vc-restore' },
          h('div', { className: 'sw-hint' }, '回退会逐节写回并各生成一个新版本、取消确认；正在生成中的节会跳过。'),
          ...restoreView.items.filter((x) => x.action !== 'unchanged').slice(0, 120).map((x) => h('div', { className: 'sw-vc-nodechg-row', key: x.id },
            h('span', { className: 'sw-vc-nodechg-t', title: x.id }, x.title || x.id),
            h('span', { className: x.action === 'write' ? 'sw-imp-badge sw-imp-changed' : 'sw-imp-badge' }, x.action === 'write' ? '会写回' : '跳过'),
            x.reason != null ? h('span', { className: 'sw-hint' }, x.reason) : null,
          )),
        ),
        h('div', { className: 'sw-imp-applybar' },
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-mini danger', disabled: mBusy || restoreView.counts.write === 0, onClick: () => { void doRestoreMerge(restoreView.n) } },
            mBusy ? '回退中…' : '确认回退 ' + String(restoreView.counts.write) + ' 节'),
        ),
      ),
      mtext == null ? null : h('div', { className: 'sw-vc-reader' },
        h('div', { className: 'sw-vc-reader-h' },
          h('b', null, 'v' + String(mtext.n) + ' 合稿正文'),
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-mini', onClick: () => setMtext(null) }, '关闭'),
        ),
        h('div', { className: 'sw-vc-reader-b' },
          h(ArtPreview, { text: mtext.text, dir: props.dir, onPreview: setArtZoom })),
      ),
    ),
  )

  const versions = [...(detail?.versions ?? [])].sort((a, b) => b.n - a.n)
  const selectedRow = versions.find((v) => v.n === selectedVerN) ?? null
  const currentVerN = detail?.current ?? versions[0]?.n ?? 0
  const prevVerN = selectedVerN > 0 ? (versions.find((x) => x.n < selectedVerN)?.n ?? 0) : 0
  const selHeadingNum = selStat == null
    ? ''
    : formatTreeHeadingNum(detailNums?.[selStat.id] ?? treeNums?.[selStat.id], selStat.title)
  const selDisplayTitle = selStat == null
    ? ''
    : (selHeadingNum !== '' ? selHeadingNum + ' ' + selStat.title : selStat.title)

  const toggleNoteEditor = (row: VersionRow): void => {
    if (noteEditN === row.n) {
      setNoteEditN(null)
      setNoteEditVal('')
    } else {
      setConfirmN(0)
      setRestoreNote('')
      setNoteEditN(row.n)
      setNoteEditVal(row.note ?? '')
    }
  }

  const toggleRestoreConfirm = (row: VersionRow): void => {
    const next = row.n === confirmN ? 0 : row.n
    setNoteEditN(null)
    setNoteEditVal('')
    setConfirmN(next)
    setRestoreNote('')
  }

  const noteEditorBar = selectedRow != null && noteEditN === selectedRow.n
    ? h('div', { className: 'sw-vnote-edit sw-vc-inline-bar' },
      h('input', {
        type: 'text',
        className: 'sw-vnote-edit-in',
        maxLength: 500,
        autoFocus: true,
        disabled: noteEditBusy,
        value: noteEditVal,
        placeholder: '输入该版本的修改原因（留空保存即清空备注，回车保存）…',
        onChange: (e: { target: { value: string } }) => setNoteEditVal(e.target.value),
        onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            void saveVersionNote(selectedRow.n)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            setNoteEditN(null)
            setNoteEditVal('')
          }
        },
      }),
      h('button', {
        type: 'button',
        className: 'sw-mini pri',
        disabled: noteEditBusy,
        onClick: () => { void saveVersionNote(selectedRow.n) },
      }, noteEditBusy ? '保存中…' : '保存'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: noteEditBusy,
        onClick: () => { setNoteEditN(null); setNoteEditVal('') },
      }, '取消'),
    )
    : null

  const restoreConfirmBar = selectedRow != null && confirmN === selectedRow.n
    ? h('div', { className: 'sw-vc-confirm sw-vc-confirm-wrap sw-vc-inline-bar' },
      h('div', { className: 'sw-vconfirm-top' },
        h('span', { className: 'sw-hint' }, isCoverNode
          ? ('回滚到 v' + String(selectedRow.n) + ' = 还原该版封面正文与历史图片 + 新建一版（不改写历史）')
          : ('回滚到 v' + String(selectedRow.n) + ' = 写回旧内容 + 新建一版 + 取消确认')),
        h('span', { className: 'sw-grow' }),
        h('button', { className: 'sw-mini danger', disabled: busy, onClick: () => { void doRestore(selectedRow.n) } }, busy ? '…' : '确定回滚'),
        h('button', { className: 'sw-mini', onClick: () => { setConfirmN(0); setRestoreNote('') } }, '取消'),
      ),
      h('input', {
        type: 'text',
        className: 'sw-vconfirm-note',
        maxLength: 500,
        disabled: busy,
        value: restoreNote,
        placeholder: '修改备注（选填，留空默认：回滚自 v' + String(selectedRow.n) + '）',
        'aria-label': '回滚修改备注',
        onChange: (e: { target: { value: string } }) => setRestoreNote(e.target.value),
        onKeyDown: (e: { key: string; preventDefault(): void }) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void doRestore(selectedRow.n)
          }
        },
      }),
    )
    : null

  const mobileNodeDetailPane = isCompactMobile && mobilePane === 'detail'
    ? (() => {
      const displayReadingText = reading == null ? '' : (isFormNode ? localizeInfoList(reading.text, formLabels) : reading.text)
      const sp = displayReadingText === '' ? null : splitPendingTips(displayReadingText)
      const unarchivedRels = reading == null ? [] : findUnarchivedImageRels(reading.text, selectedVerN, currentVerN, versions)
      const mobSubMeta = selectedRow != null
        ? fmtAt(selectedRow.at)
          + (outcomeText(selectedRow.outcome) !== '' ? ' · ' + outcomeText(selectedRow.outcome) : '')
          + (selectedRow.n === (detail?.current ?? -1) ? ' · 当前' : '')
          + (selectedRow.n === (detail?.confirmed ?? -1) ? ' · 已确认' : '')
        : ''
      return h('div', { className: 'sw-vc-reader-pane' },
        h('div', { className: 'sw-mob-backbar sw-vc-mob-backbar' },
          h('button', {
            type: 'button',
            className: 'sw-mob-backbtn',
            onClick: () => setMobilePane('list'),
          }, '‹ 返回列表'),
          h('div', { className: 'sw-hdr-titlewrap sw-vc-mob-tw' },
            h('span', { className: 'sw-mob-backtitle', title: selDisplayTitle }, selDisplayTitle !== '' ? selDisplayTitle : '节点版本'),
            mobSubMeta !== '' ? h('div', { className: 'sw-hdr-submeta' }, mobSubMeta) : null,
          ),
        ),
        versions.length > 0
          ? h(HScrollBar, { className: 'sw-vc-mobbar', size: 'sub', fadeBg: '#f8fafc', 'aria-label': '版本选择与操作条' },
            h('select', {
              className: 'sw-input sw-vc-sel',
              'aria-label': '选择节点版本',
              value: String(selectedVerN),
              onChange: (e: { target: { value: string } }) => {
                const nextN = Number(e.target.value)
                if (nextN > 0) void selectVersion(nextN)
              },
            }, versions.map((v) => h('option', { key: v.n, value: String(v.n) },
              'v' + String(v.n)
              + (v.n === (detail?.current ?? -1) ? ' (当前)' : '')
              + (v.n === (detail?.confirmed ?? -1) ? ' (已确认)' : ''),
            ))),
            selectedRow != null
              ? h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: noteEditBusy,
                onClick: () => toggleNoteEditor(selectedRow),
              }, selectedRow.note != null && selectedRow.note !== '' ? '改备注' : '加备注')
              : null,
            selectedRow != null && selectedRow.n !== currentVerN
              ? h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: busy,
                onClick: () => toggleRestoreConfirm(selectedRow),
              }, '回滚到此版')
              : null,
            detail?.isFile === true
              ? h('button', {
                type: 'button',
                className: 'sw-mini pri',
                disabled: openingVer != null || selectedVerN <= 0,
                onClick: () => { if (selectedVerN > 0) void openVersionFile(selectedVerN) },
              }, openingVer === selectedVerN ? '打开中…' : '打开文件')
              : null,
            (!isNonPreviewFile && prevVerN > 0)
              ? h('button', {
                key: 'cmp',
                type: 'button',
                className: 'sw-mini',
                disabled: cmpBusy,
                onClick: () => { void runCompare({ a: prevVerN, b: selectedVerN }) },
              }, cmpBusy ? '对比中…' : '对比上一版')
              : null,
          )
          : null,
        err === '' ? null : h('div', { className: 'sw-warn', style: { margin: '6px 10px 0' } }, err),
        detailErr !== '' ? h('div', { className: 'sw-warn', style: { margin: '6px 10px 0' } }, detailErr) : null,
        cmpErr === '' ? null : h('div', { className: 'sw-warn', style: { margin: '6px 10px 0' } }, cmpErr),
        selectedRow != null && selectedRow.note != null && selectedRow.note !== '' && noteEditN !== selectedRow.n
          ? h('div', { className: 'sw-vnote-bar', style: { margin: '6px 10px 0' } }, selectedRow.note)
          : null,
        noteEditorBar,
        restoreConfirmBar,
        selStat == null
          ? h('div', { className: 'sw-vc-empty' }, '未选择节点')
          : selStat.hasOutput === false
            ? h('div', { className: 'sw-vc-empty' }, '这个节点没有产物路径（output），不会有版本。')
            : versions.length === 0
              ? h('div', { className: 'sw-vc-empty' }, isCoverNode
                ? '还没有封面历史版本。保存封面编辑或切换应用封面模板后会自动归档。'
                : '还没有版本。生成成功、表单提交、人工保存产物或回滚后才会出现在这里。')
              : isCoverNode && selectedRow != null
                ? h(VersionCoverPreviewPanel, {
                  dir: props.dir,
                  selectedRow,
                  isCurrent: selectedRow.n === currentVerN,
                  busy,
                  compact: true,
                })
                : detail?.isFile === true
                ? (isPreviewableImageOutput(detail.output)
                  ? h(VersionSvgPreview, {
                    dir: props.dir,
                    unitId: sel,
                    output: String(detail.output ?? ''),
                    selectedN: selectedVerN,
                    versions,
                    onZoom: setArtZoom,
                    compact: true,
                  })
                  : h('div', { className: 'sw-vc-empty' }, '该节点为文件类产物（' + String(detail.output ?? '') + '），点击上方「打开文件」用系统程序打开 v' + String(selectedVerN) + ' 副本。'))
                : readLoading
                  ? h('div', { className: 'sw-vc-empty' }, '正在读取 v' + String(selectedVerN) + ' 正文…')
                  : reading == null
                    ? h('div', { className: 'sw-vc-empty' }, '未读取到版本正文')
                    : reading.text === ''
                      ? h('div', { className: 'sw-vc-empty' }, '（这一版是空内容）')
                      : h('div', { className: 'sw-vc-reader-b' },
                        unarchivedRels.length > 0
                          ? h(AlertBanner, { tone: 'info' },
                            '提示：v' + String(selectedVerN) + ' 归档于插图快照生效前，未能保留当时的旧图，下方插图当前显示为磁盘最新图；此后新生成或重生成的版本将自动独立保存每版插图。',
                          )
                          : null,
                        sp != null && sp.tips.length > 0
                          ? h(AlertBanner, {
                            tone: 'warning',
                            title: '【待确认】提示（共 ' + String(sp.tips.length) + ' 条，不进合稿正文）',
                          },
                            sp.tips.map((t, ti) => h('div', { key: 'vctm-' + String(ti), style: { fontSize: '12.5px', lineHeight: 1.55 } }, '• ' + t)),
                          )
                          : null,
                        sp != null && sp.body.trim() !== ''
                          ? h(ArtPreview, {
                            text: sp.body,
                            dir: props.dir,
                            onPreview: setArtZoom,
                            resolveImageSrc: createVersionImageResolver(
                              props.dir, sel, selectedVerN, versions, (rel) => contentMediaUrl(props.dir, rel),
                            ),
                          })
                          : h('div', { className: 'sw-dim' }, '（这一版仅包含上方【待确认】提示，无正文内容）'),
                      ),
      )
    })()
    : null

  const filtering = q.trim() !== ''
  const foldTreeNodes = useMemo<ModTreeFoldNode[]>(() => {
    const convert = (list: VcTreeMod[]): ModTreeFoldNode[] => {
      const out: ModTreeFoldNode[] = []
      for (const m of list) {
        const isMergedSingle = m.children.length === 0 && m.leaves.length === 1 && m.leaves[0].title.trim() === m.title.trim()
        if (isMergedSingle) continue
        out.push({ id: m.id, children: convert(m.children) })
      }
      return out
    }
    return convert(filteredTree)
  }, [filteredTree])
  const treeFoldState = useMemo(() => computeModTreeFoldState(foldTreeNodes, collapsed), [foldTreeNodes, collapsed])
  const treeFoldLabels = useMemo(() => getModTreeFoldLabels(treeFoldState), [treeFoldState])
  const handleTreeExpandStep = (): void => {
    if (filtering) return
    setCollapsed((prev) => stepExpandModTree(foldTreeNodes, prev))
  }
  const handleTreeCollapseStep = (): void => {
    if (filtering) return
    setCollapsed((prev) => stepCollapseModTree(foldTreeNodes, prev))
  }

  const renderLeafRow = (n: NodeStat, level: number, mergedModId?: string): unknown => {
    const rawNum = mergedModId != null
      ? (treeNums?.[mergedModId] ?? treeNums?.[n.id] ?? detailNums?.[n.id])
      : (treeNums?.[n.id] ?? detailNums?.[n.id])
    const num = formatTreeHeadingNum(rawNum, n.title, level === 0)
    const isRootLeaf = hasTree && level === 0 && mergedModId != null
    const verCls = n.count >= 2 ? ' is-multi' : (n.count === 1 ? ' is-single' : ' is-empty')
    const verTxt = n.count > 0 ? 'v' + String(n.current) : '—'
    const padLeft = hasTree
      ? 'calc(6px + var(--sw-tree-indent, 16px) * ' + String(level) + ')'
      : '8px'
    return h('div', {
      key: n.id,
      className: 'sw-vc-leaf' + (n.id === sel ? ' on' : '') + (isRootLeaf ? ' is-root' : ''),
      style: { paddingLeft: padLeft },
      onClick: () => {
        setSel(n.id)
        if (isCompactMobile) setMobilePane('detail')
      },
      title: (num !== '' ? num + ' ' : '') + n.title
        + (n.count > 0 ? ' · 共 ' + String(n.count) + ' 版 · ' + fmtAt(n.lastAt) : ' · 暂无版本'),
    },
      hasTree ? h('span', { className: 'sw-vc-caret sw-caret-empty', 'aria-hidden': 'true' }) : null,
      h('span', { className: 'sw-vc-leaf-t' },
        num !== '' ? h('span', { className: 'sw-hnum sw-vc-hnum' }, num) : null,
        n.title,
      ),
      h('span', { className: 'sw-vc-leaf-ver' + verCls }, verTxt),
    )
  }

  const renderTreeMod = (m: VcTreeMod, level: number): unknown => {
    // 同名独子章自动合并展示（与工作台大纲口径一致）
    if (m.children.length === 0 && m.leaves.length === 1 && m.leaves[0].title.trim() === m.title.trim()) {
      return renderLeafRow(m.leaves[0], level, m.id)
    }
    const isCollapsed = !filtering && collapsed[m.id] === true
    const pre = isPreludeHeadingItem(m)
    const mNum = pre ? '' : formatTreeHeadingNum(treeNums?.[m.id], m.title, level === 0)
    return h('div', { key: 'mod:' + m.id, className: 'sw-vc-tmod' },
      h('div', {
        className: 'sw-vc-chap' + (level === 0 ? ' is-root' : '') + (pre ? ' pre' : ''),
        style: { paddingLeft: 'calc(6px + var(--sw-tree-indent, 16px) * ' + String(level) + ')' },
        title: (mNum !== '' ? mNum + ' ' : '') + m.title,
        onClick: () => {
          if (filtering) return
          setCollapsed((prev) => ({ ...prev, [m.id]: !(prev[m.id] === true) }))
        },
      },
        h('span', { className: 'sw-vc-caret' }, isCollapsed ? '▸' : '▾'),
        h('span', { className: 'sw-vc-chap-t' },
          mNum !== '' ? h('span', { className: 'sw-hnum sw-vc-hnum' }, mNum) : null,
          m.title,
        ),
        pre ? h('span', { className: 'sw-mod-pre-tag' }, '前置') : null,
      ),
      isCollapsed
        ? null
        : h('div', { className: 'sw-vc-tkids' },
          ...orderedModChildren(m.leaves, m.children).map((entry) =>
            entry.kind === 'node'
              ? renderLeafRow(entry.item, level + 1)
              : renderTreeMod(entry.item, level + 1),
          ),
        ),
    )
  }

  const noteToolbarBtn = selectedRow != null
    ? h('button', {
      type: 'button',
      className: 'sw-mini',
      disabled: noteEditBusy,
      title: selectedRow.note != null && selectedRow.note !== '' ? '修改该版本的修改备注' : '为该版本增加备注',
      onClick: () => toggleNoteEditor(selectedRow),
    }, selectedRow.note != null && selectedRow.note !== '' ? '修改版本备注' : '增加版本备注')
    : null

  const nodeTab = h('div', { className: 'sw-vc-body sw-vc-three' + (isCompactMobile ? ' sw-mob-single' : '') },
    // 左栏：可折叠章节目录树（缺省 mods 时回退清爽单行列表；手机端 detail 态隐藏）
    !isCompactMobile || mobilePane === 'list'
      ? h('div', { className: 'sw-vc-side' },
        h('div', { className: 'sw-vc-side-top' },
          h('input', {
            className: 'sw-input sw-vc-search', placeholder: '搜章节或备注…', value: q,
            onChange: (e: { target: { value: string } }) => setQ(e.target.value),
          }),
          h('div', { className: 'sw-vc-filters' },
            h('div', { className: 'sw-nlm-vseg', role: 'group', 'aria-label': '筛选节点' },
              h('button', { type: 'button', className: only === 'all' ? 'on' : undefined, onClick: () => setOnly('all') }, '全部'),
              h('button', { type: 'button', className: only === 'multi' ? 'on' : undefined, onClick: () => setOnly('multi') }, '有多版'),
            ),
            hasTree
              ? h('div', { className: 'sw-ap-toc-hacts sw-vc-fold-acts', role: 'group', 'aria-label': '目录逐级展开与收起' },
                h('button', {
                  type: 'button',
                  className: 'sw-ap-toc-hbtn',
                  disabled: filtering || !treeFoldState.hasAnyCollapsed,
                  title: filtering ? '搜索时自动展开命中章节' : treeFoldLabels.expandTitle,
                  onClick: handleTreeExpandStep,
                }, '展开'),
                h('button', {
                  type: 'button',
                  className: 'sw-ap-toc-hbtn',
                  disabled: filtering || !treeFoldState.hasExpandedL1Plus,
                  title: filtering ? '搜索时自动展开命中章节' : treeFoldLabels.collapseTitle,
                  onClick: handleTreeCollapseStep,
                }, '收起'),
              )
              : null,
          ),
        ),
        loading
          ? h('div', { className: 'sw-vc-empty' }, '读取中…')
          : ovErr !== ''
            ? h('div', { className: 'sw-vc-empty sw-err' },
              h('div', null, ovErr),
              h('button', {
                type: 'button',
                className: 'sw-mini pri',
                style: { marginTop: '8px' },
                onClick: () => { void loadOv() },
              }, '重新加载'),
            )
            : (hasTree ? (filteredTree.length === 0 && coverShown == null) : shown.length === 0)
              ? h('div', { className: 'sw-vc-empty' }, nodes.length === 0 ? '这个项目还没有节点' : '没有匹配的章节')
              : h('div', { className: 'sw-vc-list' },
                hasTree
                  ? [
                    coverShown != null
                      ? h('div', {
                        key: COVER_VERSION_UNIT_ID,
                        className: 'sw-vc-leaf sw-vc-leaf-cover' + (sel === COVER_VERSION_UNIT_ID ? ' on' : ''),
                        onClick: () => {
                          setSel(COVER_VERSION_UNIT_ID)
                          if (isCompactMobile) setMobilePane('detail')
                        },
                        title: '文档封面' + (coverShown.count > 0 ? ' · 共 ' + String(coverShown.count) + ' 版 · ' + fmtAt(coverShown.lastAt) : ' · 暂无版本'),
                      },
                        h('span', { className: 'sw-vc-caret sw-caret-empty', 'aria-hidden': 'true' }),
                        h('span', { className: 'sw-vc-leaf-t' }, '文档封面'),
                        h('span', {
                          className: 'sw-vc-leaf-ver' + (coverShown.count >= 2 ? ' is-multi' : (coverShown.count === 1 ? ' is-single' : ' is-empty')),
                        }, coverShown.count > 0 ? 'v' + String(coverShown.current) : '—'),
                      )
                      : null,
                    ...filteredTree.map((m) => renderTreeMod(m, 0)),
                  ]
                  : shown.map((n) => renderLeafRow(n, 0)),
              ),
      )
      : null,
    // 手机端 detail 态：顶部返回条 + HScrollBar 版本操作条 + 全高正文阅读区
    mobileNodeDetailPane,
    // 中栏（桌面/平板）：当前节点的精简版本卡片链（无重复按钮、不暴露内部 ID）
    !isCompactMobile
      ? h('div', { className: 'sw-vc-mid' },
        selStat == null
          ? h('div', { className: 'sw-vc-empty' }, nodes.length === 0 ? '没有可看的节点' : '左边选一个章节看版本')
          : h('div', { className: 'sw-vc-main-in' },
            h('div', { className: 'sw-vc-hero sw-vc-mid-h' },
              h('div', { className: 'sw-vc-hero-t', title: selDisplayTitle }, selDisplayTitle),
              h(InfoHelpButton, {
                compact: true,
                title: '节点版本统计',
                items: [
                  selStat.count > 0
                    ? { label: '版本统计', value: '共 ' + String(selStat.count) + ' 版 · 总计 ' + fmtBytes(selStat.bytes) }
                    : { label: '版本统计', value: '暂无版本' },
                  '点选下方版本卡片即可在右侧渲染正文；存在 2 个及以上版本时可对比任意两版差异。',
                ],
              }),
            ),
            err === '' ? null : h('div', { className: 'sw-warn', style: { margin: '6px 12px 0' } }, err),
            detailErr !== ''
              ? h('div', { className: 'sw-warn', style: { margin: '6px 12px 0' } }, detailErr)
              : selStat.hasOutput === false
                ? h('div', { className: 'sw-vc-empty' }, '这个节点没有产物路径（output），不会有版本。')
                : versions.length === 0
                  ? h('div', { className: 'sw-vc-empty' }, isCoverNode
                    ? '还没有封面历史版本。保存封面编辑或切换应用封面模板后会自动归档。'
                    : '还没有版本。生成成功、表单提交、人工保存产物或回滚后才会出现在这里。')
                  : isNonPreviewFile
                    ? h(HScrollBar, { className: 'sw-vc-toolbar', innerClassName: 'sw-vc-cmp', size: 'sub', fadeBg: '#ffffff' },
                      h('span', { className: 'sw-hint' }, '文件类节点不支持正文对比'),
                      noteToolbarBtn,
                    )
                    : versions.length >= 2
                      ? h(HScrollBar, { className: 'sw-vc-toolbar', innerClassName: 'sw-vc-cmp', size: 'sub', fadeBg: '#ffffff' },
                        h('select', {
                          className: 'sw-input sw-vc-sel', 'aria-label': '基准版本', value: String(cmpA),
                          onChange: (e: { target: { value: string } }) => setCmpA(Number(e.target.value)),
                        }, versions.map((v) => h('option', { key: v.n, value: String(v.n) }, 'v' + String(v.n)))),
                        h('span', { className: 'sw-hint' }, '⇄'),
                        h('select', {
                          className: 'sw-input sw-vc-sel', 'aria-label': '对比版本', value: String(cmpB),
                          onChange: (e: { target: { value: string } }) => setCmpB(Number(e.target.value)),
                        }, versions.map((v) => h('option', { key: v.n, value: String(v.n) }, 'v' + String(v.n)))),
                        h('button', { className: 'sw-mini pri', disabled: cmpBusy, onClick: () => { void runCompare() } }, cmpBusy ? '对比中…' : '对比'),
                        noteToolbarBtn,
                        cmpErr === '' ? null : h('span', { className: 'sw-warn' }, cmpErr),
                      )
                      : selectedRow != null
                        ? h(HScrollBar, { className: 'sw-vc-toolbar', innerClassName: 'sw-vc-cmp', size: 'sub', fadeBg: '#ffffff' }, noteToolbarBtn)
                        : null,
            versions.length === 0 ? null : h('div', { className: 'sw-vc-vlist' },
              versions.map((v) => h('div', {
                className: 'sw-vc-vrow' + (selectedVerN === v.n ? ' on' : ''),
                key: v.n,
                onClick: () => { void selectVersion(v.n) },
              },
                h('div', { className: 'sw-vc-vrow-top' },
                  h('span', { className: 'sw-vc-vn' }, 'v' + String(v.n)),
                  outcomeText(v.outcome) !== '' ? h('span', { className: 'sw-vc-vkind' }, outcomeText(v.outcome)) : null,
                  h('span', { className: 'sw-vc-vbadges' },
                    v.n === (detail?.current ?? -1) ? h('span', { className: 'sw-badge sw-badge-cur' }, '当前') : null,
                    v.n === (detail?.confirmed ?? -1) ? h('span', { className: 'sw-badge sw-badge-ok' }, '已确认') : null,
                  ),
                ),
                h('div', { className: 'sw-vc-vrow-sub' },
                  fmtAt(v.at)
                  + (isCoverNode && v.coverName ? ' · ' + v.coverName : '')
                  + (isCoverNode && v.assetCount != null ? ' · ' + (v.assetCount > 0 ? String(v.assetCount) + ' 张图' : '纯文字') : '')
                  + ' · ' + fmtBytes(v.bytes),
                ),
                v.note != null && v.note !== ''
                  ? h('div', { className: 'sw-vnote-bar' }, v.note)
                  : null,
              )),
            ),
          ),
      )
      : null,
    // 右栏（桌面/平板）：内嵌直看正文 + 唯一统一操作出口（不重复堆中间卡片已有标签）
    !isCompactMobile
      ? h('div', { className: 'sw-vc-reader-pane' },
        selStat == null || versions.length === 0 || selectedVerN <= 0
          ? h('div', { className: 'sw-vc-empty' },
            selStat == null ? '请在左侧选择章节' : (isCoverNode ? '点选中间任意版本，右侧将直接仿真渲染文档封面' : '点选中间任意版本，右侧将直接内嵌渲染正文'))
          : isCoverNode && selectedRow != null
            ? h(VersionCoverPreviewPanel, {
              dir: props.dir,
              selectedRow,
              isCurrent: selectedRow.n === currentVerN,
              busy,
              onToggleRestore: () => toggleRestoreConfirm(selectedRow),
              noteEditorBar,
              restoreConfirmBar,
            })
            : detail?.isFile === true
            ? h('div', { className: 'sw-vc-reader-in' },
              h('div', { className: 'sw-vc-reader-h' },
                h('div', { className: 'sw-vc-reader-hl' },
                  h('b', null, 'v' + String(selectedVerN) + ' 文件快照'),
                ),
                h('div', { className: 'sw-vc-reader-acts' },
                  isPreviewImageFile && prevVerN > 0
                    ? h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      disabled: cmpBusy,
                      onClick: () => { void runCompare({ a: prevVerN, b: selectedVerN }) },
                    }, '对比上一版')
                    : null,
                  selectedRow != null && selectedRow.n !== currentVerN
                    ? h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      disabled: busy,
                      onClick: () => toggleRestoreConfirm(selectedRow),
                    }, '回滚到此版')
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'sw-mini pri',
                    disabled: openingVer != null,
                    onClick: () => { void openVersionFile(selectedVerN) },
                  }, openingVer === selectedVerN ? '打开中…' : '用系统程序打开'),
                ),
              ),
              noteEditorBar,
              restoreConfirmBar,
              isPreviewableImageOutput(detail.output)
                ? h(VersionSvgPreview, {
                  dir: props.dir,
                  unitId: sel,
                  output: String(detail.output ?? ''),
                  selectedN: selectedVerN,
                  versions,
                  onZoom: setArtZoom,
                })
                : h('div', { className: 'sw-vc-empty' }, '该节点为文件类产物（' + String(detail.output ?? '') + '），点击上方按钮用系统默认程序打开 v' + String(selectedVerN) + ' 的只读副本。'),
            )
            : (() => {
              const displayReadingText = reading == null ? '' : (isFormNode ? localizeInfoList(reading.text, formLabels) : reading.text)
              const sp = displayReadingText === '' ? null : splitPendingTips(displayReadingText)
              const unarchivedRels = reading == null ? [] : findUnarchivedImageRels(reading.text, selectedVerN, currentVerN, versions)
              return h('div', { className: 'sw-vc-reader-in' },
                h('div', { className: 'sw-vc-reader-h' },
                  h('div', { className: 'sw-vc-reader-hl' },
                    h('b', null, 'v' + String(selectedVerN) + (isFormNode ? ' 表单快照' : ' 正文')),
                  ),
                  h('div', { className: 'sw-vc-reader-acts' },
                    selectedRow != null && selectedRow.n !== currentVerN
                      ? h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: busy,
                        title: '回滚到 v' + String(selectedRow.n) + '（生成新版本）',
                        onClick: () => toggleRestoreConfirm(selectedRow),
                      }, '回滚到此版')
                      : null,
                  ),
                ),
                noteEditorBar,
                restoreConfirmBar,
                readLoading
                  ? h('div', { className: 'sw-vc-empty' }, '正在读取 v' + String(selectedVerN) + ' 正文…')
                  : reading == null
                    ? h('div', { className: 'sw-vc-empty' }, '点选左侧任意版本查看正文')
                    : reading.text === ''
                      ? h('div', { className: 'sw-vc-empty' }, '（这一版是空内容）')
                      : h('div', { className: 'sw-vc-reader-b' },
                        unarchivedRels.length > 0
                          ? h(AlertBanner, { tone: 'info' },
                            '提示：v' + String(selectedVerN) + ' 归档于插图快照生效前，未能保留当时的旧图，下方插图当前显示为磁盘最新图；此后新生成或重生成的版本将自动独立保存每版插图。',
                          )
                          : null,
                        sp != null && sp.tips.length > 0
                          ? h(AlertBanner, {
                            tone: 'warning',
                            title: '【待确认】提示（共 ' + String(sp.tips.length) + ' 条，不进合稿正文）',
                          },
                            sp.tips.map((t, ti) => h('div', { key: 'vct-' + String(ti), style: { fontSize: '12.5px', lineHeight: 1.55 } }, '• ' + t)),
                          )
                          : null,
                        sp != null && sp.body.trim() !== ''
                          ? h(ArtPreview, {
                            text: sp.body,
                            dir: props.dir,
                            onPreview: setArtZoom,
                            resolveImageSrc: createVersionImageResolver(
                              props.dir, sel, selectedVerN, versions, (rel) => contentMediaUrl(props.dir, rel),
                            ),
                          })
                          : h('div', { className: 'sw-dim' }, '（这一版仅包含上方【待确认】提示，无正文内容）'),
                      ),
              )
            })(),
      )
      : null,
  )

  return h('div', { className: 'sw-vc' },
    h('div', { className: 'sw-vc-head' },
      h('div', { className: 'sw-hdr-titlewrap' },
        h('span', { className: 'sw-title sw-hdr-title' }, '版本管理'),
      ),
      !isCompactMobile || mobilePane === 'list'
        ? h('div', { className: 'sw-seg sw-vc-tabseg', role: 'tablist', 'aria-label': '版本视图' },
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': tab === 'nodes',
            className: tab === 'nodes' ? 'on' : undefined,
            onClick: () => { setTab('nodes'); setMobilePane('list') },
          }, '节点版本'),
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': tab === 'merge',
            className: tab === 'merge' ? 'on' : undefined,
            onClick: () => { setTab('merge'); setMobilePane('list') },
          }, '合稿版本'),
        )
        : null,
      h('div', { className: 'sw-grow' }),
      // 版本体积与说明统一收拢至 × 左侧 ?（切换与操作后自动刷新，不再放置冗余刷新按钮）
      h(InfoHelpButton, {
        title: '内容版本说明',
        items: [
          { label: '版本库占用', value: fmtBytes(ov?.totalBytes ?? 0) },
          { label: '章节总数', value: String(nodes.length) + ' 节' },
          '每次生成成功、手动保存或回滚都会新建一版；支持任意两版红字对照与一键回滚。',
        ],
      }),
      !isCompactMobile && props.onToggleFullscreen != null
        ? h('button', {
          type: 'button',
          className: 'sw-imp-fsbtn' + (props.fullscreen === true ? ' on' : ''),
          title: props.fullscreen === true ? '退出全屏 (Esc)' : '全屏查看',
          'aria-label': props.fullscreen === true ? '退出全屏 (Esc)' : '全屏查看',
          'aria-pressed': props.fullscreen === true,
          onClick: props.onToggleFullscreen,
        }, renderFullscreenSvgIcon(props.fullscreen === true))
        : null,
      h('button', { type: 'button', className: 'sw-x', onClick: props.onBack, title: '关闭内容版本', 'aria-label': '关闭弹层' }, '×'),
    ),
    tab === 'nodes' ? nodeTab : mergeTab,
    /** 节点/封面版本统一对比宽弹窗：正文/Word 修订 + 封面双版仿真对照 + 独立 SVG/图片共用 sw-sheet-cmp */
    cmpOpen && (isCoverNode || isPreviewImageFile || cmpText != null)
      ? (() => {
        const cmpVersionOptions = buildCompareVersionOptions(detail?.versions ?? [], detail?.current, detail?.confirmed)
        const handleCmpLeft = (nextA: number): void => {
          const next = resolveCompareVersionChange(cmpA, cmpB, { kind: 'left', n: nextA })
          void runCompare({ a: next.left, b: next.right })
        }
        const handleCmpRight = (nextB: number): void => {
          const next = resolveCompareVersionChange(cmpA, cmpB, { kind: 'right', n: nextB })
          void runCompare({ a: next.left, b: next.right })
        }
        const handleCmpSwap = (): void => {
          const next = resolveCompareVersionChange(cmpA, cmpB, { kind: 'swap' })
          void runCompare({ a: next.left, b: next.right })
        }
        return h('div', {
          className: 'sw-sheetwrap' + (!isCompactMobile && cmpFullscreen ? ' is-fullscreen' : ''),
          onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
            maskDown.current = e.target === e.currentTarget
          },
          onClick: (e: { target: unknown; currentTarget: unknown }) => {
            const hit = maskDown.current && e.target === e.currentTarget
            maskDown.current = false
            if (hit) requestCloseCmp()
          },
        },
          h('div', {
            className: 'sw-sheet wide sw-sheet-cmp' + (!isCompactMobile && cmpFullscreen ? ' is-fullscreen' : ''),
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': 'v' + String(cmpA) + ' → v' + String(cmpB) + ' 版本对比',
            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          },
            h('div', { className: 'sw-sheet-b' },
              h('div', { className: 'sw-cmp-body' },
                isCoverNode
                  ? h(VersionCoverComparePanel, {
                    dir: props.dir,
                    leftVersion: cmpA,
                    rightVersion: cmpB,
                    versions,
                    versionOptions: cmpVersionOptions,
                    onChangeLeft: handleCmpLeft,
                    onChangeRight: handleCmpRight,
                    onSwap: handleCmpSwap,
                    onClose: () => setCmpOpen(false),
                    fullscreen: !isCompactMobile && cmpFullscreen,
                    onToggleFullscreen: !isCompactMobile ? () => setCmpFullscreen((v) => !v) : undefined,
                    compact: isCompactMobile,
                  })
                  : isPreviewImageFile
                  ? h(VersionSvgComparePanel, {
                    dir: props.dir,
                    unitId: sel,
                    output: String(detail?.output ?? ''),
                    title: selDisplayTitle,
                    leftVersion: cmpA,
                    rightVersion: cmpB,
                    versions,
                    versionOptions: cmpVersionOptions,
                    onChangeLeft: handleCmpLeft,
                    onChangeRight: handleCmpRight,
                    onSwap: handleCmpSwap,
                    onZoom: setArtZoom,
                    onComparePair: setCmpImgPair,
                    onClose: () => setCmpOpen(false),
                    fullscreen: !isCompactMobile && cmpFullscreen,
                    onToggleFullscreen: !isCompactMobile ? () => setCmpFullscreen((v) => !v) : undefined,
                    compact: isCompactMobile,
                  })
                  : cmpText == null ? null : (() => {
                    const allRows = detail?.versions ?? []
                    const leftMissing = findUnarchivedImageRels(cmpText.a, cmpA, currentVerN, allRows)
                    const rightMissing = findUnarchivedImageRels(cmpText.b, cmpB, currentVerN, allRows)
                    const missingLabels = [
                      ...(leftMissing.length > 0 ? ['v' + String(cmpA)] : []),
                      ...(rightMissing.length > 0 && cmpB !== cmpA ? ['v' + String(cmpB)] : []),
                    ]
                    const cmpMediaNotice = missingLabels.length > 0
                      ? '提示：' + missingLabels.join('、') + ' 归档于插图快照生效前，未能保留当时的旧图，对应插图当前显示为磁盘最新图；此后新生成或重生成的版本将自动独立保存每版插图。'
                      : undefined
                    return h(RedlineView, {
                      left: isFormNode ? localizeInfoList(cmpText.a, formLabels) : cmpText.a,
                      right: isFormNode ? localizeInfoList(cmpText.b, formLabels) : cmpText.b,
                      leftLabel: 'v' + String(cmpA),
                      rightLabel: 'v' + String(cmpB),
                      mediaNotice: cmpMediaNotice,
                    guardRef: cmpGuardRef,
                    versionOptions: cmpVersionOptions,
                    leftVersion: cmpA,
                    rightVersion: cmpB,
                    compareBusy: cmpBusy,
                    onChangeLeft: handleCmpLeft,
                    onChangeRight: handleCmpRight,
                    onSwap: handleCmpSwap,
                    modalHeader: {
                      title: 'v' + String(cmpA) + ' → v' + String(cmpB) + ' 差异'
                        + (selDisplayTitle !== '' ? ' · ' + selDisplayTitle : ''),
                      onClose: () => setCmpOpen(false),
                      fullscreen: !isCompactMobile && cmpFullscreen,
                      onToggleFullscreen: !isCompactMobile ? () => setCmpFullscreen((v) => !v) : undefined,
                    },
                    dir: props.dir,
                    nodeId: sel,
                    nodeTitle: selDisplayTitle,
                    chapterNum: selStat != null ? (detailNums?.[selStat.id] ?? treeNums?.[selStat.id]) : undefined,
                    leftResolveImageSrc: createVersionImageResolver(
                      props.dir, sel, cmpA, detail?.versions ?? [], (rel) => contentMediaUrl(props.dir, rel),
                    ),
                    rightResolveImageSrc: createVersionImageResolver(
                      props.dir, sel, cmpB, detail?.versions ?? [], (rel) => contentMediaUrl(props.dir, rel),
                    ),
                    leftMediaSha1Map: buildVersionMediaSha1Map(detail?.versions ?? [], cmpA),
                    rightMediaSha1Map: buildVersionMediaSha1Map(detail?.versions ?? [], cmpB),
                    onPreviewImage: setArtZoom,
                    onCompareImagePair: setCmpImgPair,
                    canEditRight: detail?.isFile !== true && !isFormNode && cmpB === (detail?.current ?? -1) && sel !== '',
                    rightSha1: detail?.versions?.find((v) => v.n === cmpB)?.sha1,
                    toast: props.toast,
                    onRightSaved: (res) => {
                      textCache.current = new Map()
                      const nextN = res.n ?? cmpB
                      if (res.unchanged !== true && nextN > 0) {
                        textCache.current.set(nextN, res.text)
                        setCmpB(nextN)
                        setCmpText((prev) => (prev == null ? prev : { a: prev.a, b: res.text }))
                        setSelectedVerN(nextN)
                        setReading({ n: nextN, text: res.text })
                      }
                      props.onContentChanged?.()
                      void loadOv()
                      void apiGet<VersionList>(API + '/unit/versions?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel))
                        .then((r) => { if (r.ok === true) setDetail(r) })
                    },
                    onMediaSaved: () => {
                      props.onContentChanged?.()
                      void loadOv()
                      if (sel !== '') {
                        void apiGet<VersionList>(API + '/unit/versions?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel))
                          .then((r) => {
                            if (r.ok === true) {
                              setDetail(r)
                              if (r.current != null && r.current > 0) {
                                setCmpB(r.current)
                                setSelectedVerN(r.current)
                              }
                            }
                          })
                      }
                    },
                  })
                  })(),
              ),
            ),
          ))
      })()
      : null,
    /** 合稿版本对比宽弹窗：左右两列对照 + 下方「组成变化」折叠区 */
    mcmp == null
      ? null
      : (() => {
        const changedNodes = mcmp.nodes.filter((x) => x.changed)
        return h('div', {
          className: 'sw-sheetwrap' + (!isCompactMobile && cmpFullscreen ? ' is-fullscreen' : ''),
          onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
            maskDown.current = e.target === e.currentTarget
          },
          onClick: (e: { target: unknown; currentTarget: unknown }) => {
            const hit = maskDown.current && e.target === e.currentTarget
            maskDown.current = false
            if (hit) setMcmp(null)
          },
        },
          h('div', {
            className: 'sw-sheet wide sw-sheet-cmp' + (!isCompactMobile && cmpFullscreen ? ' is-fullscreen' : ''),
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': 'v' + String(mcmp.from) + ' → v' + String(mcmp.to) + ' 合稿版本对比',
            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          },
            h('div', { className: 'sw-sheet-h' },
              h('span', { className: 'sw-sheet-t' }, 'v' + String(mcmp.from) + ' → v' + String(mcmp.to) + ' 合稿版本对比'),
              h('span', { className: 'sw-sheet-s' }, '左右对照整册正文变化 · ' + String(changedNodes.length) + ' 个组成节点有变化'),
              h('span', { className: 'sw-grow' }),
              !isCompactMobile
                ? h('button', {
                  type: 'button',
                  className: 'sw-imp-fsbtn' + (cmpFullscreen ? ' on' : ''),
                  title: cmpFullscreen ? '退出全屏 (Esc)' : '全屏对比',
                  'aria-label': cmpFullscreen ? '退出全屏 (Esc)' : '全屏对比',
                  'aria-pressed': cmpFullscreen,
                  onClick: () => setCmpFullscreen((v) => !v),
                }, renderFullscreenSvgIcon(cmpFullscreen))
                : null,
              h('button', { className: 'sw-x', title: '关闭', 'aria-label': '关闭', onClick: () => setMcmp(null) }, '×'),
            ),
            h('div', { className: 'sw-sheet-b' },
              h('div', { className: 'sw-cmp-body sw-cmp-body-merge' },
                h(RedlineView, {
                  left: mcmp.left,
                  right: mcmp.right,
                  leftLabel: 'v' + String(mcmp.from),
                  rightLabel: 'v' + String(mcmp.to),
                  dir: props.dir,
                  onPreviewImage: setArtZoom,
                  onCompareImagePair: setCmpImgPair,
                }),
                h('div', { className: 'sw-vc-nodechg' + (mcmpNodesOpen ? '' : ' collapsed') },
                  h('div', { className: 'sw-vc-reader-h' },
                    h('b', null, '组成变化'),
                    h('span', { className: 'sw-hint' }, changedNodes.length === 0 ? '两版的节点版本完全一致' : '共 ' + String(changedNodes.length) + ' 节有变化'),
                    h('span', { className: 'sw-grow' }),
                    changedNodes.length === 0
                      ? null
                      : h('button', {
                        className: 'sw-mini',
                        onClick: () => setMcmpNodesOpen((v) => !v),
                      }, mcmpNodesOpen ? '收起' : '展开'),
                  ),
                  mcmpNodesOpen && changedNodes.length > 0
                    ? h('div', { className: 'sw-vc-nodechg-list' },
                      changedNodes.slice(0, 80).map((x) => h('div', { className: 'sw-vc-nodechg-row', key: x.id },
                        h('span', { className: 'sw-vc-nodechg-t', title: x.id }, x.title),
                        h('span', { className: 'sw-hint' }, 'v' + String(x.fromN) + ' → v' + String(x.toN)),
                      )),
                    )
                    : null,
                ),
              ),
            ),
          ))
      })(),
    h(ImageLightbox, { src: artZoom, onClose: () => setArtZoom('') }),
    h(ImageCompareLightbox, { pair: cmpImgPair, onClose: () => setCmpImgPair(null) }),
  )
}
