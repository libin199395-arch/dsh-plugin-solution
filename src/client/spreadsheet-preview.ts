/**
 * 轻量级电子表格只读在线预览组件（纯 React.createElement，零第三方依赖）：
 *  - 支持多工作表页签切换、顶部吸顶字母列标（A/B/C…）+ 左侧吸顶行号（1/2/3…）；
 *  - 支持真实合并单元格（rowSpan / colSpan）、数值右对齐等宽字体、公式角标与悬停提示；
 *  - 支持水平/垂直双向流畅滚动并挂载 data-sw-no-swipe-back="1" 防止移动端横滑误触返回。
 */
import { createElement as h, useEffect, useState } from 'react'
import type { OriginalPreviewSheet } from '../api.js'

/** 0 起列下标转 Excel 列字母（0=A, 25=Z, 26=AA） */
export function spreadsheetColLetters(index: number): string {
  let v = Math.floor(index) + 1
  if (v <= 0) return 'A'
  let out = ''
  while (v > 0) {
    const rem = (v - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    v = Math.floor((v - 1) / 26)
  }
  return out
}

export function SpreadsheetPreview(props: {
  sheets: OriginalPreviewSheet[]
  fileName: string
  downloadUrl: string
}): unknown {
  const [activeIdx, setActiveIdx] = useState(0)

  useEffect(() => {
    setActiveIdx(0)
  }, [props.sheets, props.fileName])

  const sheets = Array.isArray(props.sheets) ? props.sheets : []
  const safeIdx = activeIdx >= 0 && activeIdx < sheets.length ? activeIdx : 0
  const activeSheet = sheets[safeIdx] ?? null

  if (activeSheet == null) {
    return h('div', { className: 'sw-orig-sheet-root' },
      h('div', { className: 'sw-orig-sheet-empty' }, '当前电子表格暂无可预览的工作表'),
    )
  }

  const colHeaders: unknown[] = []
  for (let c = 0; c < activeSheet.colCount; c += 1) {
    colHeaders.push(
      h('th', {
        key: 'ch-' + String(c),
        className: 'sw-orig-sheet-colh',
        scope: 'col',
      }, spreadsheetColLetters(c)),
    )
  }

  const dimSummary = (sheets.length > 1 ? `${String(sheets.length)} 个工作表 · ` : '')
    + `共 ${String(activeSheet.totalRows)} 行 × ${String(activeSheet.totalCols)} 列`

  const isTruncated = activeSheet.truncatedRows === true || activeSheet.truncatedCols === true

  return h('div', { className: 'sw-orig-sheet-root' },
    h('div', { className: 'sw-orig-sheet-bar' },
      h('div', {
        className: 'sw-orig-sheet-tabs',
        role: 'tablist',
        'aria-label': '切换电子表格工作表',
        'data-sw-no-swipe-back': '1',
      },
        ...sheets.map((sh, idx) => h('button', {
          key: 'sh-' + String(idx) + '-' + sh.name,
          type: 'button',
          role: 'tab',
          'aria-selected': idx === safeIdx,
          className: 'sw-orig-sheet-tab' + (idx === safeIdx ? ' on' : ''),
          title: `${sh.name}（${String(sh.totalRows)} 行 × ${String(sh.totalCols)} 列）`,
          onClick: () => setActiveIdx(idx),
        }, sh.name)),
      ),
      h('span', { className: 'sw-orig-sheet-dim' }, dimSummary),
    ),

    isTruncated
      ? h('div', { className: 'sw-orig-trunc-bar' },
        h('span', null, `当前工作表共 ${String(activeSheet.totalRows)} 行 × ${String(activeSheet.totalCols)} 列，在线预览展示前 ${String(activeSheet.rows.length)} 行 × ${String(activeSheet.colCount)} 列，完整数据请下载原件查看。`),
        h('a', {
          className: 'sw-mini',
          href: props.downloadUrl,
          download: props.fileName,
        }, '下载原件'),
      )
      : null,

    h('div', {
      className: 'sw-orig-sheet-scroll',
      'data-sw-no-swipe-back': '1',
    },
      activeSheet.rows.length === 0 || activeSheet.colCount === 0
        ? h('div', { className: 'sw-orig-sheet-empty' }, '该工作表为空')
        : h('table', { className: 'sw-orig-sheet-tbl' },
          h('thead', null,
            h('tr', null,
              h('th', { className: 'sw-orig-sheet-corner', scope: 'col', 'aria-label': '行号' }, ''),
              ...colHeaders,
            ),
          ),
          h('tbody', null,
            activeSheet.rows.map((row) => h('tr', { key: 'r-' + String(row.rowNum) },
              h('th', { className: 'sw-orig-sheet-rowh', scope: 'row' }, String(row.rowNum)),
              row.cells.map((cell) => {
                const hasFormula = typeof cell.formula === 'string' && cell.formula !== ''
                const isMerged = (cell.rowSpan != null && cell.rowSpan > 1) || (cell.colSpan != null && cell.colSpan > 1)
                const cls = 'sw-orig-sheet-td'
                  + (cell.num === true ? ' is-num' : '')
                  + (hasFormula ? ' has-formula' : '')
                  + (isMerged ? ' is-merged' : '')
                const title = hasFormula
                  ? '公式：=' + String(cell.formula).replace(/^=/, '')
                  : (cell.text.length > 40 ? cell.text : undefined)
                return h('td', {
                  key: 'c-' + String(row.rowNum) + '-' + String(cell.c),
                  className: cls,
                  ...(cell.rowSpan != null && cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
                  ...(cell.colSpan != null && cell.colSpan > 1 ? { colSpan: cell.colSpan } : {}),
                  ...(title != null ? { title } : {}),
                }, cell.text !== '' ? cell.text : '\u00a0')
              }),
            )),
          ),
        ),
    ),
  )
}
