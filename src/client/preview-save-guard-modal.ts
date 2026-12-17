/**
 * 合稿全文预览「包含删除章/节点时的强防呆保存确认弹窗」（纯 React，零外部依赖）。
 *
 * 防呆红线：
 *  1. 严禁 Enter 快捷键直接触发确认删除（仅 Esc 可取消关闭）；
 *  2. 存在运行中（status === 'doing'）节点时红色硬拦截并禁用确认按钮；
 *  3. 必须手动勾选复选框核对清单后，红色主按钮「确认保存并删除」才可点击；
 *  4. 提供「撤销本次删除」快捷反悔按钮，一键还原待删章/节点且保留其余正文修改。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { pushRecentVersionNote } from './version-note.js'
import type { PendingDeleteSummary, PreservedModuleInfo } from './preview-node-delete.js'

const NOTE_MAX_LEN = 500

export interface PreviewSaveGuardModalProps {
  summary: PendingDeleteSummary
  /** 同时存在待保存的正文修改章节名称列表 */
  textChangeTitles: string[]
  /** 是否同时存在封面草稿修改 */
  hasCoverChange: boolean
  busy?: boolean
  onConfirm: (note: string) => void
  onUndoDeletes: () => void
  onCancel: () => void
}

/** 格式化选中删除操作后的轻提示文案（供 assemblepreview.ts 复用以压缩大文件行数） */
export function formatSelectionDeleteToast(
  summary: PendingDeleteSummary,
  preservedModules: readonly PreservedModuleInfo[],
  emptiedWithoutHeadingCount: number,
): string {
  const parts: string[] = []
  if (summary.moduleCount > 0) parts.push(String(summary.moduleCount) + ' 个章')
  const nonModCount = summary.nodeCount + summary.figureCount
  if (nonModCount > 0) parts.push(String(nonModCount) + ' 个节点')
  let msg = parts.length > 0
    ? '已将 ' + parts.join('、') + '移出预览（可 Ctrl+Z 撤销，点「保存修改」后生效）'
    : '已移出预览（可 Ctrl+Z 撤销，点「保存修改」后生效）'
  if (preservedModules.length > 0) {
    const hasHidden = preservedModules.some((m) => m.reason === 'has_hidden_children')
    msg += hasHidden
      ? '；已保留含未选小节或隐藏表单/过程节点的章外壳'
      : '；已保留仍含未选中小节的章外壳'
  }
  if (emptiedWithoutHeadingCount > 0) {
    msg += '；另有节仅删空正文未选标题，请连同标题选中或补写正文'
  }
  return msg
}

export function PreviewSaveGuardModal(props: PreviewSaveGuardModalProps): unknown {
  const busy = props.busy === true
  const { summary, textChangeTitles, hasCoverChange } = props
  const [checked, setChecked] = useState(false)
  const [note, setNote] = useState('')
  const maskDown = useRef(false)

  // 若待删清单变化，重置确认勾选状态，防止旧勾选误触新清单
  const sig = summary.items.map((x) => x.id).join(',')
  useEffect(() => {
    setChecked(false)
  }, [sig])

  // 仅允许 Esc 取消关闭，严禁 Enter 直接触发永久删除
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (!busy) props.onCancel()
        return
      }
      if (e.key === 'Enter') {
        // 阻止表单/回车键意外触发提交，文本域内仅允许换行
        const tag = ((e.target as HTMLElement | null)?.tagName ?? '').toUpperCase()
        if (tag !== 'TEXTAREA') {
          e.preventDefault()
          e.stopPropagation()
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [busy, props.onCancel])

  const hasOtherTextEdits = textChangeTitles.length > 0
  const canConfirm = !busy && !summary.hasDoing && checked && summary.totalCount > 0
  const otherSummaryList = [
    ...(hasCoverChange ? ['封面'] : []),
    ...textChangeTitles,
  ]

  const handleConfirm = (): void => {
    if (!canConfirm) return
    const clean = note.trim().slice(0, NOTE_MAX_LEN)
    if (clean !== '') pushRecentVersionNote(clean)
    props.onConfirm(clean)
  }

  return h('div', {
    className: 'sw-vnote-mask',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDown.current = e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown; stopPropagation?: () => void }) => {
      e.stopPropagation?.()
      const hit = maskDown.current && e.target === e.currentTarget
      maskDown.current = false
      if (hit && !busy) props.onCancel()
    },
  },
    h('div', {
      className: 'sw-vnote-box sw-ap-delguard-box',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': '确认保存并永久删除章/节点',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('div', { className: 'sw-vnote-hd' },
        h('div', { className: 'sw-vnote-hd-main' },
          h('div', { className: 'sw-vnote-title sw-ap-delguard-title' }, '确认保存并删除章节节点'),
          h('div', { className: 'sw-vnote-sub' }, '本次保存包含目录树节点删除操作，请逐项核对以下清单'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-x',
          disabled: busy,
          title: '取消（Esc）',
          'aria-label': '取消',
          onClick: props.onCancel,
        }, '×'),
      ),
      h('div', { className: 'sw-vnote-bd sw-ap-delguard-bd' },
        // 红色强警示区
        h('div', { className: 'sw-ap-delguard-warn', role: 'alert' },
          h('span', { className: 'sw-ap-delguard-warn-ico', 'aria-hidden': 'true' }, '⚠'),
          h('div', { className: 'sw-ap-delguard-warn-txt' },
            '保存后将从项目目录树中',
            h('strong', null, '永久删除'),
            '以下 ',
            h('strong', null, String(summary.totalCount)),
            ' 个章/节点，且无法通过预览撤销恢复。',
          ),
        ),
        // 运行中节点硬拦截横幅
        summary.hasDoing
          ? h('div', { className: 'sw-ap-delguard-block', role: 'alert' },
            '检测到以下节点正在运行中，禁止删除（请先中止运行或撤销本次删除）：',
            summary.items.filter((x) => x.isDoing).map((x) => (x.headingNum !== '' ? x.headingNum + ' ' : '') + x.title).join('、'),
          )
          : null,
        // 完整待删清单（可滚动）
        h('div', { className: 'sw-ap-delguard-list', role: 'list', 'aria-label': '待删除章与节点清单' },
          summary.items.map((it) => h('div', {
            key: it.id,
            className: 'sw-ap-delguard-row' + (it.isDoing ? ' is-doing' : ''),
            role: 'listitem',
          },
            h('span', { className: 'sw-ap-delguard-kind kind-' + it.kind }, it.kindLabel),
            h('span', { className: 'sw-ap-delguard-name', title: (it.headingNum !== '' ? it.headingNum + ' ' : '') + it.title },
              (it.headingNum !== '' ? it.headingNum + ' ' : '') + it.title,
            ),
            h('span', { className: 'sw-ap-delguard-badges' },
              it.isDoing
                ? h('span', { className: 'sw-ap-delguard-badge is-doing' }, '运行中')
                : null,
              it.kind !== 'module' && it.confirmed
                ? h('span', { className: 'sw-ap-delguard-badge is-conf' }, '已确认')
                : null,
              it.kind !== 'module' && it.hasOutput
                ? h('span', { className: 'sw-ap-delguard-badge is-body' }, it.kind === 'figure' ? '已有图件' : '已有正文')
                : null,
            ),
          )),
        ),
        // 同时存在的正文/封面修改摘要与可选版本备注
        otherSummaryList.length > 0
          ? h('div', { className: 'sw-ap-delguard-extra' },
            h('div', { className: 'sw-vnote-lbl' }, '同时保存其他修改：' + otherSummaryList.join('、')),
            hasOtherTextEdits
              ? h('textarea', {
                className: 'sw-vnote-in',
                rows: 2,
                maxLength: NOTE_MAX_LEN,
                disabled: busy,
                value: note,
                placeholder: '版本修改备注（选填，本弹窗按 Enter 不会直接确认删除）…',
                'aria-label': '版本修改备注',
                onChange: (e: { target: { value: string } }) => setNote(e.target.value),
              })
              : null,
          )
          : null,
        // 强制手动勾选确认复选框
        h('label', { className: 'sw-ap-delguard-chk' + (summary.hasDoing ? ' is-disabled' : '') },
          h('input', {
            type: 'checkbox',
            checked,
            disabled: busy || summary.hasDoing,
            onChange: (e: { target: { checked: boolean } }) => setChecked(e.target.checked),
          }),
          h('span', null, '我已核对以上清单，确认从项目中永久删除这 ' + String(summary.totalCount) + ' 个章/节点'),
        ),
      ),
      h('div', { className: 'sw-vnote-ft sw-ap-delguard-ft' },
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: busy,
          title: '仅恢复所有待删除章/节点到预览，保留其他正文修改',
          onClick: props.onUndoDeletes,
        }, '撤销本次删除'),
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: busy,
          onClick: props.onCancel,
        }, '取消'),
        h('button', {
          type: 'button',
          className: 'sw-btn danger',
          disabled: !canConfirm,
          onClick: handleConfirm,
        }, busy ? '保存并删除中…' : '确认保存并删除'),
      ),
    ),
  )
}
