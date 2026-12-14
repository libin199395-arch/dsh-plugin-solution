/**
 * 独立 Markdown 真合并富文本表格弹窗（`MdTableModal`，从 `ui-shared.ts` 抽离为叶子模块以彻底消除客户端循环依赖）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import type { MdTable } from './mdtable.js'
import { UnifiedTableGrid } from './table-editor.js'
import type { FormVarMenuField } from './unified-toolbar.js'

export function MdTableModal(props: {
  initial: MdTable
  isEdit: boolean
  onApply: (table: MdTable) => void
  onClose: () => void
  borderless?: boolean
  onBorderlessChange?: (v: boolean) => void
  tableStyle?: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
  onTableStyleChange?: (v: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless') => void
  formFields?: FormVarMenuField[]
  applyLabel?: string
}): unknown {
  const [table, setTable] = useState<MdTable>(() => {
    const initStyle = props.initial.tableStyle ?? props.tableStyle ?? (props.borderless ? 'borderless' : undefined)
    return {
      headers: [...props.initial.headers],
      aligns: [...props.initial.aligns],
      rows: props.initial.rows.map((r) => [...r]),
      ...(initStyle != null ? { tableStyle: initStyle } : {}),
      ...(props.initial.fontSize != null ? { fontSize: props.initial.fontSize } : {}),
      ...(props.initial.colWidths != null ? { colWidths: [...props.initial.colWidths] } : {}),
      ...(props.initial.rowHeights != null ? { rowHeights: [...props.initial.rowHeights] } : {}),
      ...(props.initial.formulas != null
        ? { formulas: Object.fromEntries(Object.entries(props.initial.formulas).map(([k, v]) => [k, { ...v }])) }
        : {}),
    }
  })
  const maskDownRef = useRef(false)

  // Esc 仅关闭表格弹窗，不穿透关闭底层编辑弹窗
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        props.onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [props.onClose])

  return h('div', {
    className: 'sw-tbl-mask',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => { maskDownRef.current = e.target === e.currentTarget },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      if (maskDownRef.current && e.target === e.currentTarget) props.onClose()
      maskDownRef.current = false
    },
  },
    h('div', { className: 'sw-tbl-box', role: 'dialog', 'aria-modal': 'true', onClick: (e: { stopPropagation(): void }) => e.stopPropagation() },
      h('div', { className: 'sw-tbl-hd' },
        h('span', { className: 'sw-tbl-title' }, props.isEdit ? '编辑当前表格' : '插入 Markdown 表格'),
        h('span', { className: 'sw-tbl-sub' },
          String(table.rows.length) + ' 行 × ' + String(table.headers.length) + ' 列 · 支持真合并、拖拽调列宽行高与 Excel/WPS Ctrl+V 粘贴'),
        h('span', { className: 'sw-grow' }),
        h('button', { type: 'button', className: 'sw-mini', onClick: props.onClose }, '×'),
      ),
      h(UnifiedTableGrid, {
        tableId: 'modal',
        table,
        mode: 'modal',
        formFields: props.formFields,
        tableStyleOverride: table.tableStyle ?? props.tableStyle ?? (props.borderless ? 'borderless' : undefined),
        onChange: (nextTbl) => {
          setTable(nextTbl)
          if (nextTbl.tableStyle !== table.tableStyle) {
            if (nextTbl.tableStyle != null) props.onTableStyleChange?.(nextTbl.tableStyle)
            props.onBorderlessChange?.(nextTbl.tableStyle === 'borderless')
          }
        },
      }),
      h('div', { className: 'sw-tbl-ft' },
        props.onTableStyleChange != null
          ? h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', color: 'var(--sw-ink)' } },
            '边框样式：',
            h('select', {
              value: table.tableStyle ?? props.tableStyle ?? (props.borderless ? 'borderless' : 'grid'),
              style: { fontSize: '12px', padding: '2px 6px', borderRadius: '4px', border: '1px solid var(--sw-line)' },
              onChange: (e: { target: { value: string } }) => {
                const v = e.target.value as 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
                setTable((prev) => ({ ...prev, tableStyle: v }))
                props.onTableStyleChange?.(v)
                props.onBorderlessChange?.(v === 'borderless')
              },
            },
              h('option', { value: 'doubleOuter' }, '外双内单'),
              h('option', { value: 'grid' }, '全网格'),
              h('option', { value: 'threeLine' }, '三线表'),
              h('option', { value: 'borderless' }, '无边框'),
            ),
          )
          : props.onBorderlessChange != null
          ? h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12.5px', cursor: 'pointer', color: 'var(--sw-ink)' } },
            h('input', {
              type: 'checkbox',
              checked: props.borderless === true,
              onChange: (e: { target: { checked: boolean } }) => props.onBorderlessChange?.(e.target.checked),
            }),
            '无边框表格（【封面表格|无边框】）',
          )
          : h('span', { className: 'sw-hint' }, '支持拖拽/Shift 框选合并与拆分、拖拽边框调列宽/行高、B/I/U/S/颜色与 Excel Ctrl+V 粘贴。'),
        h('span', { className: 'sw-grow' }),
        h('button', { type: 'button', className: 'sw-btn', onClick: props.onClose }, '取消'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          onClick: () => props.onApply(table),
        }, props.applyLabel ?? '应用到正文'),
      ),
    ),
  )
}
