/**
 * 主「版本管理」内嵌的「文档封面」历史版本仿真预览栏与双版本并排对比画布。
 *
 * 严格约束：
 *  - 全部通过统一路由 `GET /unit/version?id=__project_cover__&n=N&preview=1&renderMode=...` 拉取预览；
 *  - 仅支持 `实值预览 | 占位符` 切换，绝不展示源码 Tab 或源码 `<pre>`；
 *  - 变量/排版提示以顶栏轻量角标 `.sw-covpanel-warnpill` + Portal 浮层展示，不占画布纵向空间。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CoverPreview, type CoverPreviewLine } from './cover-render.js'
import { API, apiGet } from './http.js'
import { UiSegmented } from './ui-primitives.js'
import { UiSelectMenu } from './ui-select-menu.js'
import { AlertBanner } from './ui-shared.js'
import {
  COVER_VERSION_DISPLAY_LABEL,
  COVER_VERSION_UNIT_ID,
  formatCoverVersionOutcome,
  normalizeCoverVersionPreviewMode,
  type CoverVersionPreviewMode,
} from './version-cover-logic.js'
import { fmtVersionAt, fmtVersionBytes, renderFullscreenSvgIcon } from './version-svg-preview.js'

export {
  COVER_VERSION_DISPLAY_LABEL,
  COVER_VERSION_PREVIEW_MODES,
  COVER_VERSION_UNIT_ID,
  formatCoverVersionOutcome,
  isCoverVersionIdOrAlias,
  normalizeCoverVersionPreviewMode,
  resolveCoverComparePair,
  type CoverVersionPreviewMode,
} from './version-cover-logic.js'

export interface CoverVersionRowLite {
  n: number
  sha1: string
  bytes: number
  at: string
  outcome: string
  note?: string
  coverId?: string
  coverName?: string
  assetCount?: number
}

interface CoverVersionPreviewResp {
  ok?: boolean
  error?: string
  lines?: CoverPreviewLine[]
  warnings?: string[]
  coverName?: string
  assetCount?: number
}

const COVER_PREVIEW_MODE_OPTIONS: ReadonlyArray<{ value: CoverVersionPreviewMode; label: string }> = [
  { value: 'values', label: '实值预览' },
  { value: 'placeholder', label: '占位符' },
]

/** 封面变量/排版提示轻量角标 + Portal 浮层（供内嵌顶栏与桌面悬浮岛右上轻控条共同复用） */
export function CoverWarningsButton(props: { warnings: readonly string[] }): unknown {
  const [warnPopOpen, setWarnPopOpen] = useState(false)
  const [warnPopPos, setWarnPopPos] = useState<{ top: number; left: number } | null>(null)
  const warnBtnRef = useRef<HTMLButtonElement | null>(null)
  const warnPopRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (props.warnings.length === 0 && warnPopOpen) setWarnPopOpen(false)
  }, [props.warnings.length, warnPopOpen])

  useEffect(() => {
    if (!warnPopOpen || typeof window === 'undefined') return
    const updatePos = (): void => {
      const btn = warnBtnRef.current
      if (btn == null) return
      const rect = btn.getBoundingClientRect()
      const popW = Math.min(380, Math.max(220, window.innerWidth - 24))
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - popW - 12))
      const approxH = 260
      const belowTop = rect.bottom + 6
      const top = belowTop + approxH > window.innerHeight - 12 && rect.top > approxH + 12
        ? Math.max(12, rect.top - approxH - 6)
        : Math.max(12, Math.min(belowTop, window.innerHeight - 120))
      setWarnPopPos({ top: Math.round(top), left: Math.round(left) })
    }
    updatePos()
    const onDown = (ev: MouseEvent): void => {
      const t = ev.target as Node | null
      if (t != null && (warnBtnRef.current?.contains(t) || warnPopRef.current?.contains(t))) return
      setWarnPopOpen(false)
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        setWarnPopOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
    }
  }, [warnPopOpen])

  if (props.warnings.length === 0) return null

  const warnPopEl = warnPopOpen && warnPopPos != null && typeof document !== 'undefined' && document.body != null
    ? createPortal(
      h('div', {
        ref: warnPopRef,
        className: 'sw-covpanel-warnpop',
        role: 'dialog',
        'aria-label': '变量与排版提示',
        style: { top: String(warnPopPos.top) + 'px', left: String(warnPopPos.left) + 'px' },
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        h('div', { className: 'sw-covpanel-warnpop-h' },
          h('span', null, '变量与排版提示（不影响预览与回滚）'),
          h('button', {
            type: 'button',
            className: 'sw-covpanel-warnpop-x',
            'aria-label': '关闭提示',
            onClick: () => setWarnPopOpen(false),
          }, '×'),
        ),
        h('div', { className: 'sw-covpanel-warnpop-list' },
          ...props.warnings.map((w, idx) => h('div', { key: idx, className: 'sw-covpanel-warnpop-item' }, '· ' + w)),
        ),
      ) as any,
      document.body,
    )
    : null

  return [
    h('button', {
      key: 'warn-pill',
      ref: warnBtnRef,
      type: 'button',
      className: 'sw-covpanel-warnpill' + (warnPopOpen ? ' on' : ''),
      'aria-expanded': warnPopOpen,
      'aria-haspopup': 'dialog',
      title: '查看变量与排版提示（不影响预览与回滚）',
      onClick: (e: { stopPropagation?: () => void }) => {
        e?.stopPropagation?.()
        setWarnPopOpen((v) => !v)
      },
    }, '⚠ ' + String(props.warnings.length) + ' 项提示'),
    warnPopEl,
  ]
}

export interface VersionCoverPreviewPanelProps {
  dir: string
  selectedRow: CoverVersionRowLite
  isCurrent: boolean
  busy: boolean
  onToggleRestore?: () => void
  noteEditorBar?: unknown
  restoreConfirmBar?: unknown
  /** 移动端详情页模式（顶栏返回条与下拉已在外层展示，此处仅展示模式切换、提示角标与仿真白纸） */
  compact?: boolean
  /** 桌面悬浮岛模式由右上轻控条承载「恢复此版本」主按钮，此处隐藏重复按钮 */
  hideRestoreInHeader?: boolean
  /** 受控封面变量预览模式（桌面态由外层轻控条托管；未传时走内部状态） */
  renderMode?: CoverVersionPreviewMode
  onRenderModeChange?: (mode: CoverVersionPreviewMode) => void
  /** 桌面悬浮岛模式下隐藏内部重复的 `.sw-vc-reader-h` 标题栏 */
  hideHeader?: boolean
  /** 变量/排版提示变更时回传外层控条展示 */
  onWarningsChange?: (warnings: string[]) => void
}

export function VersionCoverPreviewPanel(props: VersionCoverPreviewPanelProps): unknown {
  const [innerRenderMode, setInnerRenderMode] = useState<CoverVersionPreviewMode>('values')
  const [loading, setLoading] = useState(true)
  const [loadErr, setLoadErr] = useState('')
  const [lines, setLines] = useState<CoverPreviewLine[]>([])
  const [warnings, setWarnings] = useState<string[]>([])

  const seqRef = useRef(0)
  const onWarningsChangeRef = useRef(props.onWarningsChange)
  onWarningsChangeRef.current = props.onWarningsChange

  const renderMode: CoverVersionPreviewMode = props.renderMode !== undefined
    ? normalizeCoverVersionPreviewMode(props.renderMode)
    : innerRenderMode

  const handleModeChange = (next: CoverVersionPreviewMode): void => {
    const norm = normalizeCoverVersionPreviewMode(next)
    props.onRenderModeChange?.(norm)
    if (props.renderMode === undefined) setInnerRenderMode(norm)
  }

  useEffect(() => {
    const seq = ++seqRef.current
    setLoading(true)
    setLoadErr('')
    setLines([])
    setWarnings([])
    onWarningsChangeRef.current?.([])
    const url = API + '/unit/version?dialog=' + encodeURIComponent(props.dir)
      + '&id=' + encodeURIComponent(COVER_VERSION_UNIT_ID)
      + '&n=' + String(props.selectedRow.n)
      + '&preview=1&renderMode=' + renderMode
    void apiGet<CoverVersionPreviewResp>(url)
      .then((j) => {
        if (seqRef.current !== seq) return
        if (j.ok !== true) {
          setLoadErr(String(j.error ?? '读取封面历史预览失败'))
          return
        }
        const nextLines = Array.isArray(j.lines) ? j.lines : []
        const nextWarnings = Array.isArray(j.warnings) ? j.warnings : []
        setLines(nextLines)
        setWarnings(nextWarnings)
        onWarningsChangeRef.current?.(nextWarnings)
      })
      .catch((e: unknown) => {
        if (seqRef.current === seq) {
          setLoadErr('读取封面历史预览失败：' + (e instanceof Error ? e.message : String(e)))
        }
      })
      .finally(() => {
        if (seqRef.current === seq) setLoading(false)
      })
  }, [props.dir, props.selectedRow.n, props.selectedRow.sha1, renderMode])

  const coverTitle = (props.selectedRow.coverName ?? '').trim() || COVER_VERSION_DISPLAY_LABEL
  const modeSegEl = h(UiSegmented<CoverVersionPreviewMode>, {
    size: 'sm',
    role: 'group',
    ariaLabel: '封面变量预览模式',
    value: renderMode,
    options: COVER_PREVIEW_MODE_OPTIONS,
    onChange: handleModeChange,
  })

  return h('div', { className: 'sw-vc-reader-in' },
    props.hideHeader === true
      ? null
      : h('div', { className: 'sw-vc-reader-h' },
        h('div', { className: 'sw-vc-reader-hl' },
          h('b', { title: 'v' + String(props.selectedRow.n) + ' · ' + coverTitle },
            'v' + String(props.selectedRow.n) + ' · ' + coverTitle),
          h(CoverWarningsButton, { warnings }),
        ),
        h('div', { className: 'sw-vc-reader-acts' },
          modeSegEl,
          props.hideRestoreInHeader !== true && props.compact !== true && !props.isCurrent && props.onToggleRestore != null
            ? h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: props.busy,
              title: '回滚到 v' + String(props.selectedRow.n) + '（还原正文与历史图片并生成新版本）',
              onClick: props.onToggleRestore,
            }, '回滚到此版')
            : null,
        ),
      ),
    props.noteEditorBar ?? null,
    props.restoreConfirmBar ?? null,
    loadErr !== ''
      ? h('div', { className: 'sw-warn', style: { margin: '10px 14px 0' } }, loadErr)
      : loading
        ? h('div', { className: 'sw-vc-empty' }, '正在加载 v' + String(props.selectedRow.n) + ' 封面仿真预览…')
        : lines.length === 0
          ? h('div', { className: 'sw-vc-empty' }, '（该版本无可渲染封面内容）')
          : h('div', { className: 'sw-vc-reader-b sw-vc-cov-reader-b' },
            h(CoverPreview, {
              key: 'vc-cov-' + String(props.selectedRow.n) + '-' + renderMode + '-' + props.selectedRow.sha1.slice(0, 8),
              lines,
              fitMode: 'width',
              format: null,
            }),
          ),
  )
}

export interface VersionCoverComparePanelProps {
  dir: string
  leftVersion: number
  rightVersion: number
  versions: CoverVersionRowLite[]
  versionOptions: Array<{ n: number; label: string }>
  onChangeLeft: (n: number) => void
  onChangeRight: (n: number) => void
  onSwap: () => void
  onClose: () => void
  fullscreen?: boolean
  onToggleFullscreen?: () => void
  compact?: boolean
  compareNotice?: string
  headerExtra?: unknown
}

/** 封面双版本 A4 仿真白纸并排对比画布（复用主版本管理统一宽弹窗 sw-sheet-cmp） */
export function VersionCoverComparePanel(props: VersionCoverComparePanelProps): unknown {
  const [renderMode, setRenderMode] = useState<CoverVersionPreviewMode>('values')
  const [loading, setLoading] = useState(true)
  const [loadErr, setLoadErr] = useState('')
  const [leftLines, setLeftLines] = useState<CoverPreviewLine[]>([])
  const [rightLines, setRightLines] = useState<CoverPreviewLine[]>([])
  const seqRef = useRef(0)

  const leftRow = props.versions.find((v) => v.n === props.leftVersion) ?? null
  const rightRow = props.versions.find((v) => v.n === props.rightVersion) ?? null

  useEffect(() => {
    const seq = ++seqRef.current
    setLoading(true)
    setLoadErr('')
    setLeftLines([])
    setRightLines([])
    const fetchOne = (n: number): Promise<CoverVersionPreviewResp> => apiGet<CoverVersionPreviewResp>(
      API + '/unit/version?dialog=' + encodeURIComponent(props.dir)
      + '&id=' + encodeURIComponent(COVER_VERSION_UNIT_ID)
      + '&n=' + String(n)
      + '&preview=1&renderMode=' + renderMode,
    )
    void Promise.all([fetchOne(props.leftVersion), fetchOne(props.rightVersion)])
      .then(([lRes, rRes]) => {
        if (seqRef.current !== seq) return
        if (lRes.ok !== true) { setLoadErr(String(lRes.error ?? '读取左侧封面版本失败')); return }
        if (rRes.ok !== true) { setLoadErr(String(rRes.error ?? '读取右侧封面版本失败')); return }
        setLeftLines(Array.isArray(lRes.lines) ? lRes.lines : [])
        setRightLines(Array.isArray(rRes.lines) ? rRes.lines : [])
      })
      .catch((e: unknown) => {
        if (seqRef.current === seq) {
          setLoadErr('加载封面版本对比失败：' + (e instanceof Error ? e.message : String(e)))
        }
      })
      .finally(() => {
        if (seqRef.current === seq) setLoading(false)
      })
  }, [props.dir, props.leftVersion, props.rightVersion, renderMode])

  const renderPane = (side: 'left' | 'right', vNum: number, row: CoverVersionRowLite | null, paneLines: CoverPreviewLine[]): unknown => {
    const name = (row?.coverName ?? '').trim() || COVER_VERSION_DISPLAY_LABEL
    const metaParts: string[] = []
    if (row != null) {
      if (row.outcome !== '') metaParts.push(formatCoverVersionOutcome(row.outcome))
      if (row.assetCount != null) metaParts.push(row.assetCount > 0 ? String(row.assetCount) + ' 张图' : '纯文字')
      metaParts.push(fmtVersionBytes(row.bytes))
      if (row.at !== '') metaParts.push(fmtVersionAt(row.at))
    }
    return h('div', { className: 'sw-vc-covcmp-pane' },
      h('div', { className: 'sw-vc-covcmp-pane-h' },
        h('span', { className: 'sw-vc-vn' }, 'v' + String(vNum)),
        h('span', { className: 'sw-vc-covcmp-name', title: name }, name),
        h('span', { className: 'sw-vc-covcmp-meta' }, metaParts.join(' · ')),
      ),
      row?.note != null && row.note !== ''
        ? h('div', { className: 'sw-vnote-bar', style: { margin: '6px 10px 0' } }, row.note)
        : null,
      h('div', { className: 'sw-vc-covcmp-pane-b' },
        paneLines.length === 0
          ? h('div', { className: 'sw-vc-empty' }, '（该版本无可渲染封面内容）')
          : h(CoverPreview, {
            key: 'vc-covcmp-' + side + '-' + String(vNum) + '-' + renderMode + '-' + String(row?.sha1 ?? '').slice(0, 8),
            lines: paneLines,
            fitMode: 'width',
            format: null,
          }),
      ),
    )
  }

  const coverVersionSelectOptions = props.versionOptions.map((o) => ({ value: String(o.n), label: o.label }))
  const searchableCoverVersions = coverVersionSelectOptions.length > 8

  return h('div', { className: 'sw-vc-covcmp' },
    h('div', { className: 'sw-sheet-h sw-rl-compact-h sw-rl-hdr' },
      h('div', { className: 'sw-rl-h-main' },
        h('span', { className: 'sw-sheet-t' }, 'v' + String(props.leftVersion) + ' ⇄ v' + String(props.rightVersion) + ' ' + COVER_VERSION_DISPLAY_LABEL + '对比'),
        h('div', { className: 'sw-vc-covcmp-pickers' },
          h(UiSelectMenu, {
            className: 'sw-vc-sel',
            ariaLabel: '左侧基准封面版本',
            value: String(props.leftVersion),
            options: coverVersionSelectOptions,
            searchable: searchableCoverVersions,
            searchPlaceholder: '搜索封面版本…',
            menuMinWidth: 160,
            onChange: (v: string) => {
              const n = Number(v)
              if (Number.isFinite(n) && n > 0) props.onChangeLeft(n)
            },
          }),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            title: '对调左右对比版本',
            onClick: props.onSwap,
          }, '⇄'),
          h(UiSelectMenu, {
            className: 'sw-vc-sel',
            ariaLabel: '右侧对比封面版本',
            value: String(props.rightVersion),
            options: coverVersionSelectOptions,
            searchable: searchableCoverVersions,
            searchPlaceholder: '搜索封面版本…',
            menuMinWidth: 160,
            onChange: (v: string) => {
              const n = Number(v)
              if (Number.isFinite(n) && n > 0) props.onChangeRight(n)
            },
          }),
        ),
        h('div', { className: 'sw-rl-h-right' },
          h(UiSegmented<CoverVersionPreviewMode>, {
            size: 'sm',
            role: 'group',
            ariaLabel: '封面变量预览模式',
            value: renderMode,
            options: COVER_PREVIEW_MODE_OPTIONS,
            onChange: (next) => setRenderMode(normalizeCoverVersionPreviewMode(next)),
          }),
          props.headerExtra ?? null,
          props.onToggleFullscreen != null
            ? h('button', {
              type: 'button',
              className: 'sw-imp-fsbtn' + (props.fullscreen === true ? ' on' : ''),
              title: props.fullscreen === true ? '退出全屏 (Esc)' : '全屏对比',
              'aria-label': props.fullscreen === true ? '退出全屏 (Esc)' : '全屏对比',
              'aria-pressed': props.fullscreen === true,
              onClick: props.onToggleFullscreen,
            }, renderFullscreenSvgIcon(props.fullscreen === true))
            : null,
          h('button', {
            type: 'button',
            className: 'sw-x',
            title: '关闭',
            'aria-label': '关闭',
            onClick: props.onClose,
          }, '×'),
        ),
      ),
    ),
    props.compareNotice != null && props.compareNotice !== ''
      ? h(AlertBanner, { tone: 'warning', className: 'sw-rl-cmp-notice' }, props.compareNotice)
      : null,
    loadErr !== ''
      ? h('div', { className: 'sw-warn', style: { margin: '10px 14px 0' } }, loadErr)
      : loading
        ? h('div', { className: 'sw-vc-empty' }, '正在加载双版本封面仿真对比…')
        : h('div', { className: 'sw-vc-covcmp-grid' + (props.compact === true ? ' is-compact' : '') },
          renderPane('left', props.leftVersion, leftRow, leftLines),
          renderPane('right', props.rightVersion, rightRow, rightLines),
        ),
  )
}
