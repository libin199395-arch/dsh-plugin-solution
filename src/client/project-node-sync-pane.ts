/**
 * 项目级「节点管理」弹窗 · 「与节点库同步」页签控制器、视图与纯逻辑辅助模块。
 *
 * 承接原独立「匹配节点库」弹层能力：
 * - 纯函数：`resolveMatchLibraryConfirmState`、`findParentModuleId`；
 * - Hook：`useProjectNodeSyncState`（懒加载首次扫描、重新扫描、勾选前置环节与覆盖自定义重扫、安全落盘）；
 * - 渲染：`renderProjectNodeSyncBody`、`renderProjectNodeSyncFooter`。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiPost } from './http.js'
import type { Mod } from './ui-shared.js'

export type ProjectNodeManagerTab = 'config' | 'deps' | 'sync'

export interface MatchLibraryPreview {
  scanned: number
  matched: number
  willApply: number
  skippedCustom: number
  unmatched: number
  missingPrereqs: boolean
  prereqPreview?: {
    willAdd: number
    source: 'scenario' | 'default'
    scenarioName?: string
    titles: string[]
  }
  items: Array<{
    unitId: string
    title: string
    libKey: string
    libTitle: string
    hasCustomInstruction: boolean
    willApply: boolean
    skillsCount: number
    acceptanceCount: number
  }>
}

export interface MatchLibraryConfirmState {
  willApplyCount: number
  willAddPrereqs: boolean
  canConfirm: boolean
  confirmLabel: string
}

/**
 * 计算「与节点库同步」底部确认按钮的禁用态与准确文案。
 */
export function resolveMatchLibraryConfirmState(
  preview: MatchLibraryPreview | null,
  opts: { loading: boolean; applying: boolean; addPrereqs: boolean },
): MatchLibraryConfirmState {
  const willApplyCount = preview?.willApply ?? 0
  const willAddPrereqs = preview?.missingPrereqs === true
    && opts.addPrereqs === true
    && (preview?.prereqPreview?.willAdd ?? 0) > 0
  const canConfirm = !opts.loading && !opts.applying && (willApplyCount > 0 || willAddPrereqs)
  const confirmLabel = opts.applying
    ? '写入中…'
    : (willApplyCount > 0 && willAddPrereqs
      ? '确认补齐（含前置环节）'
      : (willApplyCount === 0 && willAddPrereqs
        ? '确认补齐前置环节'
        : '确认补齐（' + String(willApplyCount) + ' 个节点）'))
  return { willApplyCount, willAddPrereqs, canConfirm, confirmLabel }
}

function findParentModuleIdInner(
  mods: readonly Mod[],
  target: string,
  parentId: string,
): string | null {
  for (const m of mods) {
    if (m.id === target) return parentId
    if (Array.isArray(m.children) && m.children.length > 0) {
      const hit = findParentModuleIdInner(m.children, target, m.id)
      if (hit != null) return hit
    }
  }
  return null
}

/**
 * 递归查找目标章的父章 ID；顶层章或不存在的 ID 返回空串 `''`。
 */
export function findParentModuleId(
  mods: readonly Mod[],
  targetModId: string,
  parentId = '',
): string {
  const target = targetModId.trim()
  if (target === '') return ''
  return findParentModuleIdInner(mods, target, parentId) ?? ''
}

interface MatchLibraryScanResp {
  ok?: boolean
  error?: string
  scanned?: number
  matched?: number
  willApply?: number
  skippedCustom?: number
  unmatched?: number
  missingPrereqs?: boolean
  prereqPreview?: {
    willAdd: number
    source: 'scenario' | 'default'
    scenarioName?: string
    titles: string[]
  }
  items?: MatchLibraryPreview['items']
}

interface MatchLibraryApplyResp {
  ok?: boolean
  error?: string
  applied?: number
  skippedCustom?: number
  prereqsAdded?: number
}

export interface ProjectNodeSyncState {
  loading: boolean
  applying: boolean
  overwriteCustom: boolean
  addPrereqs: boolean
  err: string
  preview: MatchLibraryPreview | null
  confirmState: MatchLibraryConfirmState
  scan: (opts?: { overwriteCustom?: boolean; addPrereqs?: boolean }) => Promise<void>
  toggleAddPrereqs: (next: boolean) => void
  toggleOverwriteCustom: (next: boolean) => void
  applySync: () => Promise<boolean>
}

/**
 * 「与节点库同步」页签状态与异步动作控制器（首次切入 sync 页签时懒加载扫描）。
 */
export function useProjectNodeSyncState(opts: {
  dir: string
  active: boolean
  toast: (s: string) => void
  onSaved: () => void | Promise<void>
}): ProjectNodeSyncState {
  const [loading, setLoading] = useState(false)
  const [applying, setApplying] = useState(false)
  const [overwriteCustom, setOverwriteCustom] = useState(false)
  const [addPrereqs, setAddPrereqs] = useState(true)
  const [err, setErr] = useState('')
  const [preview, setPreview] = useState<MatchLibraryPreview | null>(null)

  const mountedRef = useRef(true)
  const scannedOnceRef = useRef(false)
  const scanSeqRef = useRef(0)
  const overwriteRef = useRef(overwriteCustom)
  overwriteRef.current = overwriteCustom
  const addPrereqsRef = useRef(addPrereqs)
  addPrereqsRef.current = addPrereqs

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const scan = async (scanOpts?: { overwriteCustom?: boolean; addPrereqs?: boolean }): Promise<void> => {
    const nextOv = scanOpts?.overwriteCustom ?? overwriteRef.current
    const nextAddPrereqs = scanOpts?.addPrereqs ?? addPrereqsRef.current
    const seq = ++scanSeqRef.current
    scannedOnceRef.current = true
    setLoading(true)
    setErr('')
    try {
      const b = await apiPost<MatchLibraryScanResp>(API + '/project/match-library', {
        dialog: opts.dir,
        dryRun: true,
        overwriteCustom: nextOv,
        addPrereqs: nextAddPrereqs,
      })
      if (!mountedRef.current || seq !== scanSeqRef.current) return
      setLoading(false)
      if (b?.ok !== true) {
        setErr(String(b?.error ?? '扫描节点库失败'))
        return
      }
      setPreview({
        scanned: Number(b.scanned ?? 0),
        matched: Number(b.matched ?? 0),
        willApply: Number(b.willApply ?? 0),
        skippedCustom: Number(b.skippedCustom ?? 0),
        unmatched: Number(b.unmatched ?? 0),
        missingPrereqs: b.missingPrereqs === true,
        prereqPreview: b.prereqPreview,
        items: Array.isArray(b.items) ? b.items : [],
      })
    } catch (e: unknown) {
      if (!mountedRef.current || seq !== scanSeqRef.current) return
      setLoading(false)
      setErr('扫描节点库失败：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  useEffect(() => {
    if (!opts.active || scannedOnceRef.current) return
    void scan({ overwriteCustom: overwriteRef.current, addPrereqs: addPrereqsRef.current })
  }, [opts.active])

  const toggleAddPrereqs = (next: boolean): void => {
    setAddPrereqs(next)
  }

  const toggleOverwriteCustom = (next: boolean): void => {
    setOverwriteCustom(next)
    void scan({ overwriteCustom: next, addPrereqs: addPrereqsRef.current })
  }

  const applySync = async (): Promise<boolean> => {
    if (applying) return false
    setApplying(true)
    setErr('')
    try {
      const b = await apiPost<MatchLibraryApplyResp>(API + '/project/match-library', {
        dialog: opts.dir,
        dryRun: false,
        overwriteCustom: overwriteRef.current,
        addPrereqs: addPrereqsRef.current,
      })
      if (!mountedRef.current) return false
      setApplying(false)
      if (b?.ok !== true) {
        setErr(String(b?.error ?? '写入节点库指令失败'))
        return false
      }
      const applied = Number(b.applied ?? 0)
      const prereqsAdded = Number(b.prereqsAdded ?? 0)
      if (applied > 0 && prereqsAdded > 0) {
        opts.toast(`已为 ${applied} 个节点补齐节点库指令，并补齐前置环节 ${prereqsAdded} 项`)
      } else if (prereqsAdded > 0) {
        opts.toast(`已为当前项目补齐前置环节 ${prereqsAdded} 项（不进正文合稿）`)
      } else {
        opts.toast('已为 ' + String(applied) + ' 个节点补齐同名节点库写作指令与验收标准')
      }
      await opts.onSaved()
      if (mountedRef.current) {
        void scan({ overwriteCustom: overwriteRef.current, addPrereqs: addPrereqsRef.current })
      }
      return true
    } catch (e: unknown) {
      if (!mountedRef.current) return false
      setApplying(false)
      setErr('写入节点库指令失败：' + (e instanceof Error ? e.message : String(e)))
      return false
    }
  }

  const confirmState = resolveMatchLibraryConfirmState(preview, { loading, applying, addPrereqs })

  return {
    loading,
    applying,
    overwriteCustom,
    addPrereqs,
    err,
    preview,
    confirmState,
    scan,
    toggleAddPrereqs,
    toggleOverwriteCustom,
    applySync,
  }
}

/**
 * 渲染「与节点库同步」页签主体区域（纯函数，无 Hook）。
 */
export function renderProjectNodeSyncBody(sync: ProjectNodeSyncState): unknown {
  const { loading, applying, overwriteCustom, addPrereqs, err, preview, confirmState } = sync
  return h('div', { className: 'sw-pdeps-sync' },
    loading
      ? h('div', { className: 'sw-pi-stats' }, '正在本地扫描项目章节与全局节点库…')
      : preview != null
        ? [
          h('div', { key: 'sum', className: 'sw-pi-stats' },
            '共扫描正文节点 ' + String(preview.scanned) + ' 个 · '
            + '命中同名节点库 ' + String(preview.matched) + ' 个 · '
            + '本次将补齐 ' + String(preview.willApply) + ' 个'
            + (preview.skippedCustom > 0 ? ' · 跳过自定义指令 ' + String(preview.skippedCustom) + ' 个' : ''),
          ),
          preview.missingPrereqs === true && (preview.prereqPreview?.willAdd ?? 0) > 0
            ? h('label', { key: 'prereq', className: 'sw-pi-lib', style: { fontSize: '12.5px' } },
              h('input', {
                type: 'checkbox',
                checked: addPrereqs,
                disabled: applying,
                onChange: (e: { target: { checked: boolean } }) => sync.toggleAddPrereqs(e.target.checked),
              }),
              '同时补齐前置环节（将新增 ' + String(preview.prereqPreview?.willAdd ?? 0) + ' 项：'
              + ((preview.prereqPreview?.titles ?? []).join('、') || '项目关键信息确认')
              + '，不进正文合稿）',
            )
            : null,
          preview.skippedCustom > 0 || overwriteCustom
            ? h('label', { key: 'ov', className: 'sw-pi-lib', style: { fontSize: '12.5px' } },
              h('input', {
                type: 'checkbox',
                checked: overwriteCustom,
                disabled: applying,
                onChange: (e: { target: { checked: boolean } }) => sync.toggleOverwriteCustom(e.target.checked),
              }),
              '同时覆盖已有手工定制写作指令的节点',
            )
            : null,
          preview.items.length === 0
            ? h('div', { key: 'empty', className: 'sw-hint' },
              confirmState.willAddPrereqs
                ? '当前项目中未找到与节点库同名的正文章节，但可直接点击下方按钮无损补齐缺失的前置环节。'
                : '当前项目中未找到与节点库同名的正文章节，无需修改。',
            )
            : h('div', { key: 'list', className: 'sw-ml-list' },
              ...preview.items.map((it) => h('div', { key: it.unitId, className: 'sw-ml-row' + (it.willApply ? '' : ' skip') },
                h('span', { className: 'sw-pi-pill' }, it.unitId),
                h('span', { className: 'sw-ml-title', title: it.title }, it.title),
                h('span', { className: 'sw-ml-key', title: it.libKey }, '→ ' + it.libKey),
                it.willApply
                  ? h('span', { className: 'sw-pi-tag ok' },
                    '将补齐'
                    + (it.skillsCount > 0 ? ' · ' + String(it.skillsCount) + '技能' : '')
                    + (it.acceptanceCount > 0 ? ' · ' + String(it.acceptanceCount) + '验收' : ''),
                  )
                  : h('span', { className: 'sw-pi-tag blank', title: '该节点已有手工定制指令，默认保留' }, '已有自定义·跳过'),
              )),
            ),
        ]
        : null,
    err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
  )
}

/**
 * 渲染「与节点库同步」页签底部动作栏（纯函数，无 Hook）。
 */
export function renderProjectNodeSyncFooter(
  sync: ProjectNodeSyncState,
  onRequestClose: () => void,
): unknown {
  const { applying, confirmState } = sync
  return h('div', { className: 'sw-pdeps-foot' },
    h('div', { className: 'sw-pdeps-foot-l' },
      h('span', { className: 'sw-pdeps-foot-stat' }, '本地匹配，不影响已有正文与确认状态'),
    ),
    h('div', { className: 'sw-pdeps-foot-r' },
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: applying,
        onClick: onRequestClose,
      }, '取消'),
      h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: !confirmState.canConfirm,
        onClick: () => { void sync.applySync() },
      }, confirmState.confirmLabel),
    ),
  )
}
