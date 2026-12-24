/**
 * 项目工作台左侧目录树专属前置「文档封面」项的定位纯函数与右侧「文档封面」实时工作区面板。
 *
 * 封面（`_源/封面.md` + `_源/封面.json`）独立于任务调度与前置表单：
 *  - 目录树中作为专属虚拟前置项（`WORK_COVER_SEL_ID`）渲染，不计入章 `done/total`；
 *  - 右侧面板复用 `CoverPreview`（A4 仿真白纸预览）与 `ProjectCoverModal`（可视化编辑/导入/存入全局库）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DocFormatRecord } from '../formatlib.js'
import { ProjectCoverModal } from './cover-manager.js'
import { CoverPreview, type CoverEntryView, type CoverPreviewLine } from './cover-render.js'
import { API, apiGet, apiPost } from './http.js'
import {
  resolveCoverPanelControlsState,
  type CoverPanelControlsInput,
  type CoverPanelControlsState,
} from './project-cover-panel-state.js'
import { HScrollBar, SW_LIBRARY_MUTATED_EVENT, type Mod } from './ui-shared.js'
import { getWorkspaceAvailWidth } from './im-dock-state.js'

export {
  resolveCoverPanelControlsState,
  type CoverPanelControlsInput,
  type CoverPanelControlsState,
}

/** 左侧目录树「封面」专属前置项的固定虚拟选态 ID */
export const WORK_COVER_SEL_ID = '__project_cover__'

/** 左侧目录树与右侧封面工作区统一界面展示标题（与合稿全局预览左侧目录对齐） */
export const WORK_COVER_LABEL = '封面'

/** 目录树「文档封面」行右侧摘要状态 */
export interface ProjectCoverSummary {
  name: string
  source: 'project' | 'library' | 'preset' | 'none'
}

/**
 * 计算目录树中「封面」专属前置项的挂载位置：
 *  - 筛选中（`filtering === true`）：隐藏，避免干扰状态筛选结果；
 *  - 其余任意情况（无论是否存在前置章、空项目、新建项目还是导入项目）：
 *    永远固定在目录树与大纲抽屉最上方第一项独立显示（`targetModId: null`）。
 */
export function resolveCoverTreePlacement(
  _mods: readonly Mod[],
  filtering: boolean,
): { show: boolean; targetModId: string | null } {
  if (filtering) return { show: false, targetModId: null }
  return { show: true, targetModId: null }
}

type CoverResp = {
  ok?: boolean
  error?: string
  covers?: CoverEntryView[]
  current?: { id: string; name: string } | null
  source?: 'project' | 'library' | 'preset' | 'none'
  id?: string
  name?: string
  md?: string
  lines?: CoverPreviewLine[]
  warnings?: string[]
  currentVersion?: number
  versionCount?: number
}

type CoverPreviewResp = {
  ok?: boolean
  error?: string
  md?: string
  lines?: CoverPreviewLine[]
  warnings?: string[]
}

interface StagedPreset {
  id: string
  name: string
  md: string
  lines: CoverPreviewLine[]
  warnings: string[]
}

export interface ProjectCoverPanelProps {
  dir: string
  docFormat?: DocFormatRecord | null
  toast: (s: string) => void
  /** 外部变更序号（表单提交 / 助手修改后自增），驱动实时封面预览同步刷新 */
  externalRev?: number
  /** 外部强制刷新序号（主版本管理回滚封面后自增），清空暂存态并重载最新封面 */
  refreshSeq?: number
  /** 封面保存或刷新后同步目录树摘要与外层工作台 */
  onCoverChanged?: (summary: ProjectCoverSummary, opts?: { refreshWork?: boolean }) => void
  /** 打开主「版本管理」并自动定位选中文档封面 */
  onOpenVersions?: () => void
  /** 快捷打开合稿全文预览 */
  onOpenAssemblePreview?: () => void
  /** 宽屏（>=768px）：收起目录 / 展开目录切换按钮 */
  tabletExpandBtn?: { expanded: boolean; onToggle: () => void }
  /** 手机窄屏（<768px）：返回大纲目录树 */
  onBackToTree?: () => void
  /** 窄屏/分屏：打开左侧滑出目录抽屉 */
  onOpenOutline?: () => void
  outlineOpen?: boolean
  /** 窄屏抽屉遮罩模式 */
  overlay?: boolean
  onClose?: () => void
}

function sourceBadgeLabel(source: 'project' | 'library' | 'preset' | 'none'): string {
  if (source === 'project') return '项目独立副本'
  if (source === 'library') return '继承封面库模板'
  return '默认封面'
}

export function ProjectCoverPanel(props: ProjectCoverPanelProps): unknown {
  const [loading, setLoading] = useState(true)
  const [loadErr, setLoadErr] = useState('')
  const [covers, setCovers] = useState<CoverEntryView[]>([])
  const [source, setSource] = useState<'project' | 'library' | 'preset' | 'none'>('none')
  const [currentId, setCurrentId] = useState('')
  const [currentName, setCurrentName] = useState('')
  const [currentMd, setCurrentMd] = useState('')
  const [lines, setLines] = useState<CoverPreviewLine[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [renderMode, setRenderMode] = useState<'values' | 'placeholder'>('values')
  const [previewBusy, setPreviewBusy] = useState(false)
  const [switchingPreset, setSwitchingPreset] = useState(false)
  const [staged, setStaged] = useState<StagedPreset | null>(null)
  const [applying, setApplying] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [currentVersion, setCurrentVersion] = useState(0)
  const [versionCount, setVersionCount] = useState(0)
  const [warnPopOpen, setWarnPopOpen] = useState(false)
  const [warnPopPos, setWarnPopPos] = useState<{ top: number; left: number } | null>(null)
  const [presetMenuOpen, setPresetMenuOpen] = useState(false)
  const [presetMenuPos, setPresetMenuPos] = useState<{ top: number; left: number; minWidth: number; maxWidth: number } | null>(null)

  const drawerDown = useRef(false)
  const reqSeqRef = useRef(0)
  const presetSeqRef = useRef(0)
  const warnBtnRef = useRef<HTMLButtonElement | null>(null)
  const warnPopRef = useRef<HTMLDivElement | null>(null)
  const presetBtnRef = useRef<HTMLButtonElement | null>(null)
  const presetMenuRef = useRef<HTMLDivElement | null>(null)
  const renderModeRef = useRef<'values' | 'placeholder'>(renderMode)
  renderModeRef.current = renderMode
  const onCoverChangedRef = useRef(props.onCoverChanged)
  onCoverChangedRef.current = props.onCoverChanged

  const renderPreviewFor = async (
    md: string,
    src: 'project' | 'library' | 'preset' | 'none',
    id: string,
    mode: 'values' | 'placeholder',
  ): Promise<{ lines: CoverPreviewLine[]; warnings: string[] } | null> => {
    if (md.trim() === '') return { lines: [], warnings: [] }
    const j = await apiPost<CoverPreviewResp>(API + '/cover/preview', {
      dialog: props.dir,
      md,
      source: src,
      id,
      renderMode: mode,
    })
    if (j.ok !== true) return null
    return {
      lines: Array.isArray(j.lines) ? j.lines : [],
      warnings: Array.isArray(j.warnings) ? j.warnings : [],
    }
  }

  const loadCoverState = async (opts?: { silent?: boolean; clearStaged?: boolean; notifyWork?: boolean }): Promise<void> => {
    const seq = (reqSeqRef.current += 1)
    presetSeqRef.current += 1
    setSwitchingPreset(false)
    setPreviewBusy(false)
    if (opts?.silent !== true) setLoading(true)
    if (opts?.clearStaged === true) {
      setStaged(null)
    }
    setLoadErr('')
    try {
      const j = await apiGet<CoverResp>(API + '/cover?dialog=' + encodeURIComponent(props.dir))
      if (reqSeqRef.current !== seq) return
      if (j.ok !== true) {
        setLoadErr(String(j.error ?? '读取封面失败'))
        setLoading(false)
        return
      }
      const nextCovers = Array.isArray(j.covers) ? j.covers : []
      const nextSource = j.source ?? 'none'
      const nextId = String(j.current?.id ?? j.id ?? '').trim()
      const nextName = String(j.current?.name ?? j.name ?? '').trim()
      const nextMd = String(j.md ?? '')
      let nextLines = Array.isArray(j.lines) ? j.lines : []
      let nextWarnings = Array.isArray(j.warnings) ? j.warnings : []

      if (renderModeRef.current === 'placeholder' && nextMd.trim() !== '') {
        const pv = await renderPreviewFor(nextMd, nextSource, nextId, 'placeholder').catch(() => null)
        if (reqSeqRef.current !== seq) return
        if (pv != null) {
          nextLines = pv.lines
          nextWarnings = pv.warnings
        }
      }

      setCovers(nextCovers)
      setSource(nextSource)
      setCurrentId(nextId)
      setCurrentName(nextName)
      setCurrentMd(nextMd)
      setLines(nextLines)
      setWarnings(nextWarnings)
      if (typeof j.currentVersion === 'number') setCurrentVersion(j.currentVersion)
      if (typeof j.versionCount === 'number') setVersionCount(j.versionCount)
      if (opts?.clearStaged === true) {
        setStaged(null)
      }
      onCoverChangedRef.current?.(
        { name: nextName, source: nextSource },
        opts?.notifyWork === true ? { refreshWork: true } : undefined,
      )
    } catch (e) {
      if (reqSeqRef.current !== seq) return
      setLoadErr('读取封面失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (reqSeqRef.current === seq) setLoading(false)
    }
  }

  useEffect(() => {
    setStaged(null)
    setWarnPopOpen(false)
    setPresetMenuOpen(false)
    void loadCoverState({ silent: false, clearStaged: true })
  }, [props.dir])

  useEffect(() => {
    if ((props.externalRev ?? 0) <= 0) return
    if (editorOpen) return
    void loadCoverState({ silent: true })
  }, [props.externalRev])

  useEffect(() => {
    if ((props.refreshSeq ?? 0) <= 0) return
    presetSeqRef.current += 1
    setStaged(null)
    setWarnPopOpen(false)
    setPresetMenuOpen(false)
    void loadCoverState({ silent: true, clearStaged: true })
  }, [props.refreshSeq])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMut = (): void => {
      void loadCoverState({ silent: true })
    }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMut)
    return () => { window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMut) }
  }, [props.dir])

  const toggleRenderMode = async (nextMode: 'values' | 'placeholder'): Promise<void> => {
    if (nextMode === renderMode || previewBusy) return
    const seq = (presetSeqRef.current += 1)
    setRenderMode(nextMode)
    renderModeRef.current = nextMode
    const activeMd = staged != null ? staged.md : currentMd
    const activeSrc: 'project' | 'library' | 'preset' | 'none' = staged != null ? 'library' : source
    const activeId = staged != null ? staged.id : currentId
    if (activeMd.trim() === '') return
    setPreviewBusy(true)
    try {
      const pv = await renderPreviewFor(activeMd, activeSrc, activeId, nextMode)
      if (presetSeqRef.current !== seq) return
      if (pv == null) return
      if (staged != null) {
        setStaged((cur) => (cur == null ? null : { ...cur, lines: pv.lines, warnings: pv.warnings }))
      } else {
        setLines(pv.lines)
        setWarnings(pv.warnings)
      }
    } catch (e) {
      if (presetSeqRef.current !== seq) return
      props.toast('切换预览模式失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (presetSeqRef.current === seq) setPreviewBusy(false)
    }
  }

  const pickPreset = async (targetId: string): Promise<void> => {
    const seq = (presetSeqRef.current += 1)
    const clean = targetId.trim()
    setWarnPopOpen(false)
    if (clean === '' || (clean === currentId && staged != null)) {
      setStaged(null)
      setSwitchingPreset(false)
      setPreviewBusy(false)
      return
    }
    if (clean === currentId && staged == null) return
    setStaged(null)
    setSwitchingPreset(true)
    setPreviewBusy(true)
    setLoadErr('')
    try {
      const j = await apiGet<CoverResp>(API + '/cover?id=' + encodeURIComponent(clean))
      if (presetSeqRef.current !== seq) return
      if (j.ok !== true || typeof j.md !== 'string' || j.md.trim() === '') {
        props.toast('加载全局封面模板失败：' + String(j.error ?? '模板内容为空'))
        return
      }
      const tplId = String(j.current?.id ?? j.id ?? clean).trim()
      const tplName = String(j.current?.name ?? j.name ?? covers.find((c) => c.id === clean)?.name ?? clean).trim()
      const tplMd = j.md
      let tplLines = Array.isArray(j.lines) ? j.lines : []
      let tplWarnings = Array.isArray(j.warnings) ? j.warnings : []
      const pv = await renderPreviewFor(tplMd, 'library', tplId, renderModeRef.current).catch(() => null)
      if (presetSeqRef.current !== seq) return
      if (pv != null) {
        tplLines = pv.lines
        tplWarnings = pv.warnings
      }
      setStaged({ id: tplId, name: tplName, md: tplMd, lines: tplLines, warnings: tplWarnings })
    } catch (e) {
      if (presetSeqRef.current !== seq) return
      props.toast('加载全局封面模板失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (presetSeqRef.current === seq) {
        setSwitchingPreset(false)
        setPreviewBusy(false)
      }
    }
  }

  const executeApplyStaged = async (): Promise<void> => {
    if (staged == null || applying) return
    presetSeqRef.current += 1
    setSwitchingPreset(false)
    setPreviewBusy(false)
    setApplying(true)
    setLoadErr('')
    try {
      const j = await apiPost<CoverResp>(API + '/cover', {
        dialog: props.dir,
        type: staged.id,
        md: staged.md,
        outcome: 'switch',
      })
      if (j.ok !== true) {
        setLoadErr(String(j.error ?? '应用封面模板失败'))
        return
      }
      const appliedName = String(j.current?.name ?? staged.name).trim()
      setStaged(null)
      setWarnPopOpen(false)
      props.toast('已将封面模板「' + appliedName + '」应用到本项目（原封面已自动归档至历史版本）')
      await loadCoverState({ silent: true, clearStaged: true, notifyWork: true })
    } catch (e) {
      setLoadErr('应用封面模板失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setApplying(false)
    }
  }

  const activeLines = staged != null ? staged.lines : lines
  const activeWarnings = staged != null ? staged.warnings : warnings
  const ctrlState = resolveCoverPanelControlsState({
    hasStaged: staged != null,
    applying,
    previewBusy,
    warningCount: activeWarnings.length,
  })

  useEffect(() => {
    if (!ctrlState.showWarnPill && warnPopOpen) setWarnPopOpen(false)
  }, [ctrlState.showWarnPill, warnPopOpen])

  useEffect(() => {
    setWarnPopOpen(false)
  }, [currentId, staged?.id])

  useEffect(() => {
    if (loading || applying || previewBusy || covers.length === 0) {
      setPresetMenuOpen(false)
    }
  }, [loading, applying, previewBusy, covers.length])

  useEffect(() => {
    if (!presetMenuOpen || typeof window === 'undefined') return
    const updatePos = (): void => {
      const btn = presetBtnRef.current
      if (btn == null) return
      const rect = btn.getBoundingClientRect()
      const availW = getWorkspaceAvailWidth()
      const minWidth = Math.max(Math.round(rect.width), 200)
      const maxWidth = Math.min(320, Math.max(minWidth, availW - 24))
      const left = Math.max(12, Math.min(rect.left, availW - minWidth - 12))
      const approxH = Math.min(320, covers.length * 34 + 16)
      const belowTop = rect.bottom + 5
      const top = belowTop + approxH > window.innerHeight - 12 && rect.top > approxH + 12
        ? Math.max(12, rect.top - approxH - 5)
        : Math.max(12, Math.min(belowTop, window.innerHeight - 120))
      setPresetMenuPos({ top: Math.round(top), left: Math.round(left), minWidth, maxWidth })
    }
    updatePos()
    const onDown = (ev: MouseEvent): void => {
      const t = ev.target as Node | null
      if (t != null && (presetBtnRef.current?.contains(t) || presetMenuRef.current?.contains(t))) return
      setPresetMenuOpen(false)
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        setPresetMenuOpen(false)
        presetBtnRef.current?.focus()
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
  }, [presetMenuOpen, covers.length])

  useEffect(() => {
    if (!warnPopOpen || typeof window === 'undefined') return
    const updatePos = (): void => {
      const btn = warnBtnRef.current
      if (btn == null) return
      const rect = btn.getBoundingClientRect()
      const availW = getWorkspaceAvailWidth()
      const popW = Math.min(380, Math.max(220, availW - 24))
      const left = Math.max(12, Math.min(rect.left, availW - popW - 12))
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

  const panelIcon = (paths: string[]): unknown => h('svg', {
    className: 'sw-panel-h-ico',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    'aria-hidden': 'true',
  }, ...paths.map((d, i) => h('path', { key: i, d })))

  const selectedDropdownVal = staged != null
    ? staged.id
    : (covers.some((c) => c.id === currentId)
      ? currentId
      : (covers.find((c) => c.name === currentName)?.id ?? ''))

  const selectedDropdownLabel = staged != null
    ? staged.name
    : (covers.find((c) => c.id === selectedDropdownVal)?.name
      ?? (currentName !== '' ? currentName : '切换全局封面预设…'))

  const displayCoverName = currentName !== ''
    ? currentName
    : (source === 'project' ? '已自定义封面' : '未配置封面')

  const presetMenuPortal = presetMenuOpen
    && covers.length > 0
    && presetMenuPos != null
    && typeof document !== 'undefined'
    && document.body != null
    ? createPortal(
      h('div', {
        ref: presetMenuRef,
        className: 'sw-covpanel-selmenu',
        role: 'listbox',
        'aria-label': '全局封面预设列表',
        style: {
          top: String(presetMenuPos.top) + 'px',
          left: String(presetMenuPos.left) + 'px',
          minWidth: String(presetMenuPos.minWidth) + 'px',
          maxWidth: String(presetMenuPos.maxWidth) + 'px',
        },
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        ...covers.map((c) => {
          const isSel = c.id === selectedDropdownVal
          return h('button', {
            key: c.id,
            type: 'button',
            role: 'option',
            'aria-selected': isSel,
            className: 'sw-covpanel-selopt' + (isSel ? ' on' : ''),
            title: c.name,
            onClick: () => {
              setPresetMenuOpen(false)
              void pickPreset(c.id)
            },
          },
            h('span', { className: 'sw-covpanel-selopt-name' }, c.name),
            isSel
              ? h('span', { className: 'sw-covpanel-selopt-chk', 'aria-hidden': 'true' },
                h('svg', { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
                  h('path', { d: 'M3.5 8.5L6.5 11.5L12.5 5' }),
                ),
              )
              : null,
          )
        }),
      ) as any,
      document.body,
    )
    : null

  const warnPopoverPortal = warnPopOpen
    && ctrlState.showWarnPill
    && warnPopPos != null
    && typeof document !== 'undefined'
    && document.body != null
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
          h('span', null, '变量与排版提示（不影响预览与保存）'),
          h('button', {
            type: 'button',
            className: 'sw-covpanel-warnpop-x',
            'aria-label': '关闭提示',
            onClick: () => setWarnPopOpen(false),
          }, '×'),
        ),
        h('div', { className: 'sw-covpanel-warnpop-list' },
          ...activeWarnings.map((w, idx) => h('div', { key: idx, className: 'sw-covpanel-warnpop-item' }, '· ' + w)),
        ),
      ) as any,
      document.body,
    )
    : null

  const box = h('div', {
    className: 'sw-panel sw-covpanel',
    onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
  },
    h('div', { className: 'sw-panel-h' },
      props.onOpenOutline == null
        ? null
        : h('button', {
          type: 'button',
          className: 'sw-mini sw-panel-tocbtn' + (props.outlineOpen === true ? ' on' : ''),
          title: '打开大纲目录抽屉（原地切换节点）',
          'aria-label': '打开大纲目录',
          'aria-expanded': props.outlineOpen === true,
          onClick: () => props.onOpenOutline?.(),
        }, '☰ 目录'),
      props.onBackToTree == null
        ? null
        : h('button', {
          type: 'button',
          title: '返回大纲目录',
          className: 'sw-mini sw-panel-back',
          onClick: () => props.onBackToTree?.(),
        }, props.onOpenOutline != null ? '‹ 返回' : '‹ 目录'),
      h('div', { className: 'sw-hdr-titlewrap sw-panel-h-titlewrap' },
        h('div', { className: 'sw-panel-h-top' },
          h('span', { className: 'sw-panel-title sw-hdr-title', title: WORK_COVER_LABEL }, WORK_COVER_LABEL),
        ),
        h('div', { className: 'sw-hdr-submeta' },
          h('span', {
            className: 'sw-covpanel-src' + (source === 'project' ? ' is-project' : (source === 'library' ? ' is-library' : '')),
            title: source === 'project'
              ? '当前项目拥有独立封面副本（_源/封面.md），修改不影响全局封面库'
              : '当前直接继承全局封面库预设，保存后将生成本项目独立副本',
          }, sourceBadgeLabel(source)),
          covers.length === 0
            ? h('span', { className: 'sw-covpanel-name', title: displayCoverName }, displayCoverName)
            : null,
          ctrlState.showWarnPill
            ? h('button', {
              ref: warnBtnRef,
              type: 'button',
              className: 'sw-covpanel-warnpill' + (warnPopOpen ? ' on' : ''),
              'aria-expanded': warnPopOpen,
              'aria-haspopup': 'dialog',
              title: '查看变量与排版提示（不影响预览与保存）',
              onClick: (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                setWarnPopOpen((v) => !v)
              },
            }, ctrlState.warnPillLabel)
            : null,
        ),
      ),
      h(HScrollBar, { className: 'sw-panel-h-acts', innerClassName: 'sw-panel-h-acts-in', size: 'sub', fadeBg: 'var(--sw-card, #ffffff)' },
        covers.length > 0
          ? h('div', { className: 'sw-covpanel-presetgrp' },
            h('button', {
              ref: presetBtnRef,
              type: 'button',
              className: 'sw-covpanel-sel'
                + (presetMenuOpen ? ' is-open' : '')
                + (staged != null ? ' is-staged' : ''),
              'aria-haspopup': 'listbox',
              'aria-expanded': presetMenuOpen,
              'aria-label': '快捷切换全局封面预设',
              title: selectedDropdownLabel !== '' ? ('切换全局封面预设：' + selectedDropdownLabel) : '选择全局封面库模板进行预览并应用到本项目',
              disabled: loading || applying || previewBusy,
              onClick: (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                setWarnPopOpen(false)
                setPresetMenuOpen((v) => !v)
              },
            },
              h('span', { className: 'sw-covpanel-sel-lbl' }, selectedDropdownLabel),
              h('span', { className: 'sw-covpanel-sel-caret', 'aria-hidden': 'true' },
                h('svg', { width: 11, height: 11, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round' },
                  h('path', { d: 'M2.75 4.5L6 7.75 9.25 4.5' }),
                ),
              ),
            ),
            ctrlState.showInlineApplyCancel
              ? h('button', {
                type: 'button',
                className: 'sw-btn pri sw-covpanel-apply',
                disabled: ctrlState.applyDisabled,
                title: '将所选封面模板应用到本项目（原封面自动归档至历史版本）',
                onClick: () => { void executeApplyStaged() },
              }, ctrlState.applyLabel)
              : null,
            ctrlState.showInlineApplyCancel
              ? h('button', {
                type: 'button',
                className: 'sw-mini sw-covpanel-cancel',
                disabled: ctrlState.cancelDisabled,
                title: '取消预览并恢复显示当前项目封面',
                onClick: () => {
                  presetSeqRef.current += 1
                  setSwitchingPreset(false)
                  setPreviewBusy(false)
                  setStaged(null)
                },
              }, '取消')
              : null,
          )
          : null,
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: applying,
          title: '打开封面编辑器：支持块级可视化编辑、增删图片/表格、导入 Word 封面及存入全局模板库',
          onClick: () => setEditorOpen(true),
        }, '编辑封面'),
        props.onOpenVersions == null
          ? null
          : h('button', {
            type: 'button',
            className: 'sw-btn sw-act-sec',
            disabled: applying,
            title: currentVersion > 0 && versionCount > 0
              ? ('打开版本管理查看封面历史（当前 v' + String(currentVersion) + ' · 共 ' + String(versionCount) + ' 版）')
              : '打开版本管理查看封面历史、对比与回滚',
            onClick: () => props.onOpenVersions?.(),
          }, '版本管理'),
        h('div', { className: 'sw-cov-seg', role: 'group', 'aria-label': '封面变量预览模式' },
          h('button', {
            type: 'button',
            className: 'sw-mini' + (renderMode === 'values' ? ' on' : ''),
            disabled: previewBusy,
            title: '按「关键信息确认」实值替换封面占位符预览',
            'aria-pressed': renderMode === 'values',
            onClick: () => { void toggleRenderMode('values') },
          }, '实值预览'),
          h('button', {
            type: 'button',
            className: 'sw-mini' + (renderMode === 'placeholder' ? ' on' : ''),
            disabled: previewBusy,
            title: '显示原始 {{变量}} 占位符与结构标记',
            'aria-pressed': renderMode === 'placeholder',
            onClick: () => { void toggleRenderMode('placeholder') },
          }, '占位符'),
        ),
        props.tabletExpandBtn == null
          ? null
          : h('button', {
            type: 'button',
            className: 'sw-mini sw-panel-util sw-panel-expand' + (props.tabletExpandBtn.expanded ? ' on' : ''),
            title: props.tabletExpandBtn.expanded ? '展开目录（恢复双栏视图）' : '收起目录（全宽阅读）',
            'aria-label': props.tabletExpandBtn.expanded ? '展开目录' : '收起目录',
            'aria-pressed': props.tabletExpandBtn.expanded,
            onClick: () => props.tabletExpandBtn?.onToggle(),
          }, panelIcon(props.tabletExpandBtn.expanded
            ? ['M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M10.5 3v10', 'M7.8 6L5.8 8l2 2']
            : ['M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M10.5 3v10', 'M5.8 6l2 2-2 2'])),
        props.onClose == null || props.onBackToTree != null
          ? null
          : h('button', { type: 'button', className: 'sw-x', onClick: props.onClose, title: '关闭' }, '×'),
      ),
    ),
    h('div', { className: 'sw-panel-b sw-covpanel-body' },
      loadErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, loadErr),
      switchingPreset
        ? h('div', { className: 'sw-covpanel-empty' }, '正在加载目标封面模板预览…')
        : loading && activeLines.length === 0
          ? h('div', { className: 'sw-covpanel-empty' }, '正在加载封面预览…')
          : activeLines.length === 0
            ? h('div', { className: 'sw-covpanel-empty' },
              h('div', { className: 'sw-covpanel-empty-t' }, '当前项目尚未配置封面'),
              h('div', { className: 'sw-covpanel-empty-d' }, '可在上方快捷选择全局封面预设，或点击「编辑封面」创建/导入 Word 封面。'),
              h('button', {
                type: 'button',
                className: 'sw-btn pri',
                onClick: () => setEditorOpen(true),
              }, '编辑封面'),
            )
            : h('div', { className: 'sw-covpanel-canvas' },
              h(CoverPreview, {
                key: staged != null ? ('staged:' + staged.id) : (source + ':' + currentId),
                lines: activeLines,
                fitMode: 'width',
                format: null,
              }),
            ),
    ),
    presetMenuPortal,
    warnPopoverPortal,
    editorOpen
      ? h(ProjectCoverModal, {
        dir: props.dir,
        initialType: staged?.id || currentId || currentName,
        refreshSeq: props.refreshSeq,
        toast: props.toast,
        onClose: () => setEditorOpen(false),
        onOpenVersions: props.onOpenVersions,
        onSaved: (info) => {
          if (info.covers.length > 0) setCovers(info.covers)
          setStaged(null)
          void loadCoverState({ silent: true, clearStaged: true, notifyWork: true })
        },
        onCoversChanged: (list) => {
          setCovers(list)
        },
      })
      : null,
  )

  if (props.overlay !== true) return box
  return h('div', {
    className: 'sw-drawer',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => { drawerDown.current = e.target === e.currentTarget },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      const hitMask = drawerDown.current && e.target === e.currentTarget
      drawerDown.current = false
      if (hitMask) props.onClose?.()
    },
  }, box)
}
