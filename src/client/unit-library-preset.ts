/**
 * 全节点类型（生成类 / 固定模板 / 脚本直出 / 表单）通用的「查看节点预设」与「按节点预设重置」组件模块。
 *
 * 职责边界：
 *  - 纯展示组件（零 React Hooks，可安全嵌入任意弹窗或条件分支）；
 *  - 统一四类节点的按钮文案（「查看节点预设」/「收起预设」、「按节点预设重置」）、行内二次确认胶囊与只读左右对照面板；
 *  - 支持同类型内容差异对照与跨形态变更对照（例如当前项目改为脚本直出，而节点预设为生成类或固定模板）。
 */

import { createElement as h } from 'react'
import type { UnitForm, UnitLibraryKind, UnitLibraryPresetResponse } from '../api.js'
import { formatFormPresetSummary } from '../formschema.js'
import { PROMPT_CATS, parsePromptSections } from './ui-shared-base.js'

export function unitKindLabel(kind: UnitLibraryKind | null | undefined): string {
  if (kind === 'generated') return '生成类'
  if (kind === 'fixed') return '固定模板'
  if (kind === 'script') return '脚本直出'
  if (kind === 'form') return '表单'
  return '未知'
}

function normCompareText(s: string): string {
  return s.replace(/\r\n?/g, '\n').trim()
}

export interface UnitLibraryPresetActionsProps {
  preset: UnitLibraryPresetResponse | null
  presetBusy?: boolean
  compareOpen: boolean
  onToggleCompare: () => void
  currentKind: UnitLibraryKind
  askReset: boolean
  onSetAskReset: (open: boolean) => void
  resetBusy?: boolean
  onConfirmReset: () => void
  buttonClass?: 'sw-mini' | 'sw-btn'
  disabled?: boolean
}

/**
 * 统一的块头操作区：「查看节点预设 / 收起预设」+「按节点预设重置」+ 行内二次确认胶囊。
 */
export function UnitLibraryPresetActions(props: UnitLibraryPresetActionsProps): unknown {
  const btnCls = props.buttonClass ?? 'sw-mini'
  const noDef = props.preset != null && props.preset.hasLibraryDef === false
  const libKind = props.preset?.libraryKind ?? null
  const isCrossKind = props.preset?.hasLibraryDef === true && libKind != null && libKind !== props.currentKind
  const libKindText = unitKindLabel(libKind ?? props.currentKind)

  const resetBtnTitle = noDef
    ? '该节点在节点库中没有预设定义'
    : isCrossKind
      ? `将清除本项目覆盖并恢复为节点预设（${libKindText}）`
      : props.currentKind === 'form'
        ? '将本项目表单结构恢复为节点预设（保留已填业务数据，点击展开二次确认）'
        : `将清除本项目覆盖并恢复为节点预设（${libKindText}，点击展开二次确认）`

  const confirmHint = isCrossKind
    ? `将清除本项目覆盖并恢复为节点预设（${libKindText}），未保存的修改一并丢弃`
    : props.currentKind === 'form'
      ? '将把本项目表单结构恢复为节点预设（已填业务数据完好保留），未保存的修改一并丢弃'
      : `将清除本项目覆盖并恢复为节点预设（${libKindText}），未保存的修改一并丢弃`

  return h('span', { className: 'sw-preset-acts' },
    h('button', {
      type: 'button',
      className: btnCls + (props.compareOpen ? ' on' : ''),
      title: '查看该节点在节点库中的预设并与当前项目左右对照（只读）',
      onClick: () => props.onToggleCompare(),
    }, props.compareOpen ? '收起预设' : '查看节点预设'),
    h('button', {
      type: 'button',
      className: btnCls,
      disabled: props.disabled === true || props.resetBusy === true || noDef,
      title: resetBtnTitle,
      onClick: () => props.onSetAskReset(!props.askReset),
    }, props.resetBusy === true ? '重置中…' : '按节点预设重置'),
    props.askReset && !noDef
      ? h('span', { className: 'sw-inline-confirm', role: 'alert' },
        h('span', { className: 'sw-inline-txt', title: confirmHint }, '确认重置？'),
        isCrossKind
          ? h('span', { className: 'sw-inline-sub', title: confirmHint }, `恢复为${libKindText}`)
          : null,
        h('button', {
          type: 'button',
          className: 'sw-mini pri',
          disabled: props.resetBusy === true,
          title: confirmHint,
          onClick: () => props.onConfirmReset(),
        }, props.resetBusy === true ? '重置中…' : '确认'),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: props.resetBusy === true,
          onClick: () => props.onSetAskReset(false),
        }, '取消'),
      )
      : null,
  )
}

interface FormFieldDiffSummary {
  added: string[]
  removed: string[]
  changed: string[]
  metaChanged: boolean
}

function summarizeFormDiff(cur: UnitForm, lib: UnitForm): FormFieldDiffSummary {
  const curByKey = new Map(cur.fields.map((f) => [f.key, f]))
  const libByKey = new Map(lib.fields.map((f) => [f.key, f]))
  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []
  for (const f of cur.fields) {
    const lf = libByKey.get(f.key)
    if (lf == null) {
      added.push(`${f.label || f.key}(${f.key})`)
    } else if (JSON.stringify(f) !== JSON.stringify(lf)) {
      changed.push(`${f.label || f.key}(${f.key})`)
    }
  }
  for (const lf of lib.fields) {
    if (!curByKey.has(lf.key)) {
      removed.push(`${lf.label || lf.key}(${lf.key})`)
    }
  }
  const metaChanged = (cur.title ?? '').trim() !== (lib.title ?? '').trim()
    || (cur.intro ?? '').trim() !== (lib.intro ?? '').trim()
    || (cur.materials ?? '').trim() !== (lib.materials ?? '').trim()
    || (cur.exposeVars !== false) !== (lib.exposeVars !== false)
  return { added, removed, changed, metaChanged }
}

export interface UnitLibraryPresetComparePanelProps {
  open: boolean
  currentKind: UnitLibraryKind
  currentText: string
  /** 生成类提示词已拆分的 6 类草稿（可选；缺省从 currentText 自动拆） */
  currentPromptParts?: Record<string, string>
  /** 表单设计器当前草稿（可选；用于在表单对照顶部显示字段级增删改摘要） */
  currentForm?: UnitForm | null
  preset: UnitLibraryPresetResponse | null
  loading: boolean
  error: string
  onReload: () => void
  onClose: () => void
}

/**
 * 统一的「节点库预设对比面板」：
 *  - 顶部显示库定义 key、库预设类型（跨形态时高亮标注）、重新读取、收起；
 *  - 生成类 ↔ 生成类保留按提示词 6 类逐项左右对照；
 *  - 固定模板 / 脚本直出 / 表单 / 跨形态修改渲染清爽的左右双栏只读对照 + 一致/有差异徽标。
 */
export function UnitLibraryPresetComparePanel(props: UnitLibraryPresetComparePanelProps): unknown {
  if (!props.open) return null

  const preset = props.preset
  const hasDef = preset?.hasLibraryDef === true
  const libKind = preset?.libraryKind ?? null
  const isCrossKind = hasDef && libKind != null && libKind !== props.currentKind
  const curKindText = unitKindLabel(props.currentKind)
  const libKindText = hasDef && libKind != null ? unitKindLabel(libKind) : '无库定义'

  const effectiveCurrentText = props.currentKind === 'form' && props.currentForm != null
    ? formatFormPresetSummary(props.currentForm)
    : props.currentText

  const renderCompareBody = (): unknown => {
    if (preset == null) {
      return props.loading
        ? h('div', { className: 'sw-dim', role: 'status', 'aria-live': 'polite' }, '正在读取节点预设…')
        : null
    }

    const issueText = !hasDef
      ? (preset.libraryIssue || '这一节在节点库中没有对应定义（可能是项目内手工新建的节点）')
      : preset.libraryIssue

    // 同为生成类：保留按提示词 6 类逐项左右对照
    if (props.currentKind === 'generated' && libKind === 'generated') {
      const libParts = parsePromptSections(preset.libraryText ?? '')
      const mineParts = props.currentPromptParts ?? parsePromptSections(effectiveCurrentText)
      const rows = PROMPT_CATS
        .map(([key, label]) => {
          const mine = (mineParts[key] ?? '').trim()
          const lib = (libParts[key] ?? '').trim()
          return { key, label, mine, lib, same: mine === lib }
        })
        .filter((r) => r.mine !== '' || r.lib !== '')

      return h('div', { className: 'sw-instr', style: { gap: '7px' } },
        h('div', { className: 'sw-hint' }, '左：项目侧（当前项目）；右：节点预设（只读）。点「按节点预设重置」整节恢复预设。'),
        issueText !== '' ? h('div', { className: 'sw-warn', role: 'alert' }, issueText) : null,
        h('div', { className: 'sw-cat-cmps' },
          ...(rows.length === 0
            ? [h('div', { key: '__empty', className: 'sw-dim' }, '节点预设与当前项目侧提示词都为空。')]
            : rows.map((r) => h('div', { className: 'sw-cat-cmp', key: 'cc-' + r.key },
              h('div', { className: 'sw-cat-cmp-h' },
                h('b', null, r.label),
                h('span', { className: 'sw-cmp-badge' + (r.same ? '' : ' new') }, r.same ? '一致' : '有差异')),
              h('div', { className: 'sw-cmp-two' },
                h('div', { className: 'sw-cmp-col' },
                  h('span', { className: 'sw-cmp-t' }, '项目侧'),
                  h('pre', { className: 'sw-cmp-pre' }, r.mine === '' ? '（无）' : r.mine)),
                h('div', { className: 'sw-cmp-col lib' },
                  h('span', { className: 'sw-cmp-t' }, '节点预设'),
                  h('pre', { className: 'sw-cmp-pre' }, r.lib === '' ? '（无）' : r.lib),
                ),
              ),
            ))),
        ),
      )
    }

    const leftText = effectiveCurrentText
    const rightText = preset.libraryText ?? ''
    const isSame = hasDef && !isCrossKind && normCompareText(leftText) === normCompareText(rightText)
    const formDiff = props.currentKind === 'form' && libKind === 'form' && props.currentForm != null && preset.libraryForm != null
      ? summarizeFormDiff(props.currentForm, preset.libraryForm)
      : null

    return h('div', { className: 'sw-instr', style: { gap: '7px' } },
      h('div', { className: 'sw-hint' },
        isCrossKind
          ? `当前项目形态（${curKindText}）与节点预设形态（${libKindText}）不一致；点「按节点预设重置」将清除本地覆盖并恢复为「${libKindText}」。`
          : '左：项目侧（当前项目）；右：节点预设（只读）。点「按节点预设重置」整节恢复预设。'),
      issueText !== '' ? h('div', { className: 'sw-warn', role: 'alert' }, issueText) : null,
      formDiff != null && (formDiff.added.length > 0 || formDiff.removed.length > 0 || formDiff.changed.length > 0 || formDiff.metaChanged)
        ? h('div', { className: 'sw-cmp-diffstrip' },
          formDiff.metaChanged ? h('span', { className: 'sw-cmp-badge new' }, '表单元信息有差异') : null,
          formDiff.added.length > 0 ? h('span', { className: 'sw-cmp-badge new', title: formDiff.added.join('、') }, `项目新增 ${formDiff.added.length} 个字段`) : null,
          formDiff.removed.length > 0 ? h('span', { className: 'sw-cmp-badge new', title: formDiff.removed.join('、') }, `项目删减 ${formDiff.removed.length} 个字段`) : null,
          formDiff.changed.length > 0 ? h('span', { className: 'sw-cmp-badge new', title: formDiff.changed.join('、') }, `属性变更 ${formDiff.changed.length} 个字段`) : null,
        )
        : null,
      h('div', { className: 'sw-cat-cmp' },
        h('div', { className: 'sw-cat-cmp-h' },
          h('b', null, isCrossKind ? `跨形态对照（${curKindText} vs ${libKindText}）` : `${curKindText}预设对照`),
          h('span', { className: 'sw-cmp-badge' + (isSame ? '' : ' new') }, isSame ? '一致' : '有差异'),
        ),
        h('div', { className: 'sw-cmp-two' },
          h('div', { className: 'sw-cmp-col' },
            h('span', { className: 'sw-cmp-t' }, `项目侧（当前：${curKindText}）`),
            h('pre', { className: 'sw-cmp-pre sw-cmp-pre-tall' }, leftText.trim() === '' ? '（无）' : leftText),
          ),
          h('div', { className: 'sw-cmp-col lib' },
            h('span', { className: 'sw-cmp-t' }, `节点预设（只读：${libKindText}）`),
            h('pre', { className: 'sw-cmp-pre sw-cmp-pre-tall' }, rightText.trim() === '' ? '（无）' : rightText),
          ),
        ),
      ),
    )
  }

  return h('div', { className: 'sw-cmp' },
    h('div', { className: 'sw-cmp-h' },
      h('span', { className: 'sw-cmp-badge' }, '节点预设'),
      preset == null
        ? null
        : h('span', { className: 'sw-cmp-badge' },
          hasDef && preset.libraryKey != null ? '库定义：' + preset.libraryKey : '没有库定义'),
      hasDef && libKind != null
        ? h('span', { className: 'sw-cmp-badge' + (isCrossKind ? ' new' : '') }, '预设类型：' + libKindText)
        : null,
      isCrossKind
        ? h('span', { className: 'sw-cmp-badge new' }, `当前项目：${curKindText} → 节点预设：${libKindText}`)
        : null,
      h('span', { className: 'sw-grow' }),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: props.loading,
        onClick: () => props.onReload(),
      }, props.loading ? '读取中…' : '重新读取'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        onClick: () => props.onClose(),
      }, '收起'),
    ),
    props.error !== '' ? h('div', { className: 'sw-instr-err', role: 'alert' }, '读取失败：' + props.error) : null,
    renderCompareBody(),
  )
}
