/**
 * 在线表格编辑器单元格富文本直编组件与预设常量（从 table-editor.ts 拆出）。
 */
import { createElement as h, useEffect, useRef } from 'react'
import { domToInlineMd } from './blockparse.js'
import { cellBorderStylesOf, cssFontFamily, parseInlineRichRuns, tableBorderStylesOf } from './doc-render.js'
import { isModKey, shortcutKeyOf, stepFontSizePt, stripInlineMarkdownFormatting, toggleTextareaWrap } from './editor-shortcuts.js'
import { parseTsvClipboard, type MdTableStyle } from './mdtable.js'

export const DEFAULT_TABLE_WIDTH_CM = 14.6

export const TABLE_STYLE_OPTIONS: Array<{ value: '' | MdTableStyle; label: string }> = [
  { value: '', label: '框线:默认' },
  { value: 'doubleOuter', label: '外双内单' },
  { value: 'grid', label: '全网格' },
  { value: 'threeLine', label: '三线表' },
  { value: 'borderless', label: '无边框' },
]

export const TABLE_FONT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '字体:默认' },
  { value: '宋体', label: '宋体' },
  { value: '仿宋', label: '仿宋' },
  { value: '仿宋_GB2312', label: '仿宋_GB2312' },
  { value: '黑体', label: '黑体' },
  { value: '楷体', label: '楷体' },
  { value: '楷体_GB2312', label: '楷体_GB2312' },
  { value: '微软雅黑', label: '微软雅黑' },
  { value: '等线', label: '等线' },
  { value: 'Times New Roman', label: 'Times New Roman' },
]

const TABLE_FONT_SIZE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '字号:默认' },
  { value: '7.5', label: '六号 7.5pt' },
  { value: '9', label: '小五 9pt' },
  { value: '10', label: '10pt' },
  { value: '10.5', label: '五号 10.5pt' },
  { value: '11', label: '11pt' },
  { value: '12', label: '小四 12pt' },
  { value: '14', label: '四号 14pt' },
  { value: '15', label: '小三 15pt' },
  { value: '16', label: '三号 16pt' },
  { value: '18', label: '小二 18pt' },
  { value: '20', label: '20pt' },
  { value: '22', label: '二号 22pt' },
]

export const TABLE_SIZE_SELECT_OPTIONS = TABLE_FONT_SIZE_OPTIONS
  .filter((o) => o.value !== '')
  .map((o) => ({ pt: Number(o.value), label: o.label }))

function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function normalizeTableCellMd(s: string): string {
  return String(s ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u00a0/g, ' ')
}

/** 行内 Markdown → contentEditable HTML（支持加粗/斜体/下划线/删除线/颜色与换行，完整保留空格） */
export function tableCellMdToHtml(md: string): string {
  if (md === '') return ''
  const normalized = normalizeTableCellMd(md)
  const runs = parseInlineRichRuns(normalized)
  let html = ''
  for (const r of runs) {
    if (r.text === '') continue
    let chunk = escapeHtmlText(r.text).replace(/\r?\n/g, '<br>')
    if (r.strike === true) chunk = '<s>' + chunk + '</s>'
    if (r.underline === true) chunk = '<u>' + chunk + '</u>'
    if (r.italic === true) chunk = '<em>' + chunk + '</em>'
    if (r.bold === true) chunk = '<strong>' + chunk + '</strong>'
    if (r.color != null && r.color !== '') chunk = '<span style="color:' + r.color + '">' + chunk + '</span>'
    html += chunk
  }
  return html
}

export function placeCaretAtEnd(el: HTMLElement): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const sel = window.getSelection()
  if (sel == null) return
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

export function TableCellEditable(props: {
  cellKey: string
  initialMd: string
  style?: Record<string, string | number>
  multiSelected?: boolean
  editorRef: (el: HTMLDivElement | null) => void
  onChangeMd: (nextMd: string) => void
  onFocus?: () => void
  onBlurCommit?: (curMd: string) => void
  onSelectionSync: () => void
  onTsvPaste: (tsv: string[][]) => void
  onKeyDown: (e: {
    key: string
    code?: string
    ctrlKey: boolean
    metaKey: boolean
    altKey: boolean
    shiftKey: boolean
    preventDefault(): void
    stopPropagation(): void
  }) => void
}): unknown {
  const elRef = useRef<HTMLDivElement | null>(null)
  const lastMdRef = useRef<string>('\u0000__init__')
  const lastKeyRef = useRef<string>('')

  useEffect(() => {
    const el = elRef.current
    if (el == null) return
    const normInit = normalizeTableCellMd(props.initialMd)
    if (lastKeyRef.current !== props.cellKey) {
      el.innerHTML = tableCellMdToHtml(props.initialMd)
      lastKeyRef.current = props.cellKey
      lastMdRef.current = normInit
      return
    }
    if (lastMdRef.current !== normInit) {
      // 正在该单元格内键入时，仅当 DOM 规范化结果已与传入 initialMd 完全一致（含空格）才跳过覆写，既防跳光标又不吞空格编辑
      const isActive = typeof document !== 'undefined' && document.activeElement === el
      if (isActive && normalizeTableCellMd(domToInlineMd(el)) === normInit) {
        lastMdRef.current = normInit
        return
      }
      el.innerHTML = tableCellMdToHtml(props.initialMd)
      lastMdRef.current = normInit
      if (isActive) placeCaretAtEnd(el)
    }
  }, [props.cellKey, props.initialMd])

  const emit = (): void => {
    const el = elRef.current
    if (el == null) return
    const next = normalizeTableCellMd(domToInlineMd(el))
    if (next !== lastMdRef.current) {
      lastMdRef.current = next
      props.onChangeMd(next)
    }
  }

  return h('div', {
    ref: (el: HTMLDivElement | null) => {
      elRef.current = el
      props.editorRef(el)
    },
    className: 'sw-be-rich',
    style: props.style,
    contentEditable: true,
    suppressContentEditableWarning: true,
    onFocus: () => props.onFocus?.(),
    onInput: () => {
      emit()
      props.onSelectionSync()
    },
    onBlur: () => {
      const el = elRef.current
      if (el != null && props.onBlurCommit != null) {
        const cur = normalizeTableCellMd(domToInlineMd(el))
        lastMdRef.current = cur
        props.onBlurCommit(cur)
        return
      }
      emit()
    },
    onKeyUp: () => props.onSelectionSync(),
    onMouseUp: () => props.onSelectionSync(),
    onPaste: (e: { preventDefault(): void; clipboardData?: DataTransfer | null }) => {
      const raw = e.clipboardData?.getData('text/plain') ?? ''
      if (raw === '') return
      // 检测来自 Excel / WPS 的多格 TSV（含 Tab 或多行）
      if (raw.includes('\t')) {
        const tsv = parseTsvClipboard(raw)
        if (tsv.length > 0 && (tsv.length > 1 || (tsv[0]?.length ?? 0) > 1)) {
          e.preventDefault()
          props.onTsvPaste(tsv)
          return
        }
      }
      e.preventDefault()
      let ok = false
      try {
        if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
          ok = document.execCommand('insertText', false, raw)
        }
      } catch { ok = false }
      if (!ok && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const sel = window.getSelection()
        if (sel != null && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0)
          range.deleteContents()
          const tn = document.createTextNode(raw)
          range.insertNode(tn)
          range.setStartAfter(tn)
          range.collapse(true)
          sel.removeAllRanges()
          sel.addRange(range)
        }
      }
      emit()
    },
    onKeyDown: (e: {
      key: string
      code?: string
      ctrlKey: boolean
      metaKey: boolean
      altKey: boolean
      shiftKey: boolean
      preventDefault(): void
      stopPropagation(): void
    }) => {
      if (isModKey(e) && props.multiSelected !== true) {
        const k = shortcutKeyOf(e)
        if (!e.shiftKey && (k === 'b' || k === 'i' || k === 'u')) {
          e.preventDefault()
          e.stopPropagation()
          const cmd = k === 'b' ? 'bold' : k === 'i' ? 'italic' : 'underline'
          try { document.execCommand(cmd, false) } catch { /* ignore */ }
          emit()
          props.onSelectionSync()
          return
        }
        if (e.shiftKey && k === 'x') {
          e.preventDefault()
          e.stopPropagation()
          try { document.execCommand('strikeThrough', false) } catch { /* ignore */ }
          emit()
          props.onSelectionSync()
          return
        }
        if (!e.shiftKey && k === '\\') {
          e.preventDefault()
          e.stopPropagation()
          try { document.execCommand('removeFormat', false) } catch { /* ignore */ }
          emit()
          props.onSelectionSync()
          return
        }
      }
      props.onKeyDown(e)
    },
  })
}
