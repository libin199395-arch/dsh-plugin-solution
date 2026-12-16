/**
 * 固定模板节点可视化画布内核与纯净排版预览渲染器（被 `template-workbench-modal.ts` 的 A4 工作台与外层摘要预览卡复用）。
 *
 * 特点：
 *  - 块级直编：标题 / 段落 / 真网格表格（Tab 切格、Shift+Enter 格内换行、行列增删）/ ✨ AI 生成块 / 原始 Markdown 块；
 *  - 支持 `实值 | 占位` 切换与点击段落/单元格内 `✨ AI` 芯片直配；
 *  - 提供受控句柄 `FixedTemplateCanvasHandle`，由外层 A4 工作台顶栏 Portal `+ 插入 ▾` 驱动在真实光标处插入；
 *  - 底层严格输出标准章节 Markdown，绝不写入任何封面专有显式段落指令。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type { TemplateVarView } from '../api.js'
import { applyVarLineBreaks } from '../varbreaks.js'
import {
  addTableColumn,
  addTableRow,
  createDefaultAiBlock,
  createDefaultHeadingBlock,
  createDefaultParagraphBlock,
  createDefaultTableBlock,
  formatAiSlotToken,
  insertFixedTplBlock,
  insertTextAtCursor,
  moveFixedTplBlock,
  parseFixedTplBlocks,
  removeFixedTplBlock,
  removeTableColumn,
  removeTableRow,
  replaceInlineAiSlot,
  serializeFixedTplBlocks,
  tokenizeFixedTplInline,
  updateFixedTplBlock,
  updateTableCell,
  type FixedTplBlock,
  type FixedTplTableBlock,
} from './template-blocks.js'

export interface FixedTemplateEditorProps {
  value: string
  onChange: (next: string) => void
  vars: TemplateVarView[]
  dialog?: string
  unitId?: string
  scenarioDir?: string
  sourceLabel?: string
  modalTitle?: string
  onReset?: () => void
  resetBusy?: boolean
  warning?: string
  rows?: number
  placeholder?: string
}

export interface FixedTemplateCanvasHandle {
  insertToken: (token: string) => void
  insertBlock: (block: FixedTplBlock) => void
  openAiModal: (preferNewBlock?: boolean) => void
}

interface CaretMemo {
  target: 'block' | 'cell'
  blockId?: string
  rowIdx?: number
  colIdx?: number
  start: number
  end: number
}

interface AiModalState {
  mode: 'insert' | 'edit'
  target: 'block' | 'cell' | 'new-block'
  blockId?: string
  rowIdx?: number
  colIdx?: number
  aiIndex?: number
  key: string
  guide: string
  deps: string
}

function renderPaperInline(
  text: string,
  varMap: Map<string, TemplateVarView>,
  valueView: 'live' | 'placeholder',
  keyPrefix: string,
): unknown {
  const tokens = tokenizeFixedTplInline(text)
  if (tokens.length === 0) return '\u00a0'
  return tokens.map((tok, idx) => {
    const k = `${keyPrefix}-${String(idx)}`
    if (tok.kind === 'br') return h('br', { key: k })
    if (tok.kind === 'text') return tok.text
    if (tok.kind === 'ai') {
      return h('span', {
        key: k,
        className: 'sw-ftpl-prev-aichip',
        title: tok.guide !== '' ? `AI 槽位：${tok.key} · ${tok.guide}` : `AI 槽位：${tok.key}`,
      }, '✨ AI：' + tok.key)
    }
    const meta = varMap.get(tok.baseKey)
    const label = meta?.label || tok.baseKey
    const curVal = (meta?.currentValue ?? '').trim()
    const hasVal = curVal !== ''
    const hasFb = tok.fallback != null && tok.fallback !== ''
    const filled = hasVal || hasFb
    let shown = ''
    if (valueView === 'placeholder') {
      shown = label
    } else if (hasVal) {
      shown = tok.breaks != null && tok.breaks.length > 0 ? applyVarLineBreaks(curVal, tok.breaks) : curVal
    } else if (hasFb) {
      shown = tok.breaks != null && tok.breaks.length > 0 ? applyVarLineBreaks(tok.fallback!, tok.breaks) : tok.fallback!
    } else {
      shown = `〔未填：${label}〕`
    }
    const lines = shown.split('\n')
    const content = lines.length > 1
      ? lines.flatMap((part, pi) => (pi > 0 ? [h('br', { key: `${k}-br-${String(pi)}` }), part] : [part]))
      : shown
    return h('span', {
      key: k,
      className: 'sw-ftpl-pvar' + (filled ? '' : ' is-missing') + (valueView === 'placeholder' ? ' is-ph' : ''),
      title: `${label} · ${tok.raw}`,
    }, content)
  })
}

/**
 * 纯净成稿排版预览渲染器（用于外层紧凑摘要预览卡与 A4 弹窗「预览」态，无任何编辑框线与悬浮工具条）。
 */
export function renderFixedTemplatePaperPreview(
  md: string,
  vars: ReadonlyArray<TemplateVarView>,
  valueView: 'live' | 'placeholder' = 'live',
): unknown {
  const blocks = parseFixedTplBlocks(md)
  if (blocks.length === 0) {
    return h('div', { className: 'sw-ftpl-paper-empty' }, '（模板内容为空）')
  }
  const varMap = new Map<string, TemplateVarView>()
  for (const v of vars) varMap.set(v.key, v)

  return h('div', { className: 'sw-ftpl-prev-doc is-paper' },
    ...blocks.map((b, bi) => {
      const k = `pp-${b.id}-${String(bi)}`
      if (b.kind === 'heading') {
        const tag = b.level <= 2 ? 'h3' : (b.level === 3 ? 'h4' : 'h5')
        return h(tag, { key: k, className: `sw-ftpl-prev-hd lv-${String(Math.min(4, Math.max(2, b.level)))}` },
          renderPaperInline(b.text, varMap, valueView, k))
      }
      if (b.kind === 'table') {
        return h('div', { key: k, className: 'sw-ftpl-tblwrap' },
          h('table', { className: 'sw-ftpl-tbl is-preview' },
            h('thead', null,
              h('tr', null,
                ...b.headers.map((hd, ci) => h('th', {
                  key: `${k}-h-${String(ci)}`,
                  style: { textAlign: b.aligns[ci] ?? 'left' },
                }, renderPaperInline(hd, varMap, valueView, `${k}-h-${String(ci)}`))),
              ),
            ),
            h('tbody', null,
              ...b.rows.map((row, ri) => h('tr', { key: `${k}-r-${String(ri)}` },
                ...b.headers.map((_, ci) => h('td', {
                  key: `${k}-c-${String(ri)}-${String(ci)}`,
                  style: { textAlign: b.aligns[ci] ?? 'left' },
                }, renderPaperInline(row[ci] ?? '', varMap, valueView, `${k}-c-${String(ri)}-${String(ci)}`))),
              )),
            ),
          ),
        )
      }
      if (b.kind === 'aiBlock') {
        return h('div', { key: k, className: 'sw-ftpl-prev-aiblock' },
          h('span', { className: 'sw-ftpl-prev-aichip' }, '✨ AI 槽位：' + b.key),
          b.guide !== '' ? h('span', { className: 'sw-ftpl-prev-aiguide' }, b.guide) : null,
          b.deps.length > 0 ? h('span', { className: 'sw-ftpl-aideps' }, '引用：' + b.deps.join(',')) : null,
        )
      }
      if (b.kind === 'raw') {
        return h('pre', { key: k, className: 'sw-ftpl-prev-raw' }, renderPaperInline(b.text, varMap, valueView, k))
      }
      return h('p', { key: k, className: 'sw-ftpl-prev-p' }, renderPaperInline(b.text, varMap, valueView, k))
    }),
  )
}

/** A4 白纸内部的块级可视化直编画布内核。 */
export function FixedTemplateCanvas(props: {
  value: string
  onChange: (next: string) => void
  vars: TemplateVarView[]
  valueView: 'live' | 'placeholder'
  handleRef?: (hdl: FixedTemplateCanvasHandle | null) => void
  onRequestInsertVar?: () => void
}): unknown {
  const [blocks, setBlocks] = useState<FixedTplBlock[]>(() => parseFixedTplBlocks(props.value))
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null)
  const [activeCell, setActiveCell] = useState<{ blockId: string; rowIdx: number; colIdx: number } | null>(null)
  const [aiModal, setAiModal] = useState<AiModalState | null>(null)

  const lastSerializedRef = useRef<string>(props.value)
  const activeFieldRef = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null)
  const caretRef = useRef<CaretMemo>({ target: 'block', start: 0, end: 0 })
  const stateRef = useRef({ blocks, activeBlockId, activeCell, onChange: props.onChange })
  stateRef.current = { blocks, activeBlockId, activeCell, onChange: props.onChange }

  useEffect(() => {
    if (props.value !== lastSerializedRef.current) {
      lastSerializedRef.current = props.value
      setBlocks(parseFixedTplBlocks(props.value))
    }
  }, [props.value])

  useEffect(() => {
    if (aiModal == null) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setAiModal(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [aiModal != null])

  const varMap = useMemo(() => {
    const m = new Map<string, TemplateVarView>()
    for (const v of props.vars) m.set(v.key, v)
    return m
  }, [props.vars])

  const commitBlocks = (nextBlocks: FixedTplBlock[]): void => {
    const nextMd = serializeFixedTplBlocks(nextBlocks)
    lastSerializedRef.current = nextMd
    setBlocks(nextBlocks)
    stateRef.current.onChange(nextMd)
  }

  const recordCaret = (
    el: HTMLTextAreaElement | HTMLInputElement | null,
    meta: Omit<CaretMemo, 'start' | 'end'>,
  ): void => {
    if (el == null) return
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start
    caretRef.current = { ...meta, start, end }
  }

  const restoreFocusCaret = (el: HTMLTextAreaElement | HTMLInputElement | null, pos: number): void => {
    if (el == null) return
    setTimeout(() => {
      try {
        el.focus({ preventScroll: true })
        el.setSelectionRange(pos, pos)
      } catch { /* ignore */ }
    }, 0)
  }

  const insertTokenAtActive = (token: string): void => {
    const { blocks: curBlocks, activeBlockId: curId, activeCell: curCell } = stateRef.current
    if (curCell != null) {
      const tbl = curBlocks.find((b) => b.id === curCell.blockId)
      if (tbl != null && tbl.kind === 'table') {
        const curText = curCell.rowIdx < 0
          ? (tbl.headers[curCell.colIdx] ?? '')
          : (tbl.rows[curCell.rowIdx]?.[curCell.colIdx] ?? '')
        const same = caretRef.current.target === 'cell'
          && caretRef.current.blockId === curCell.blockId
          && caretRef.current.rowIdx === curCell.rowIdx
          && caretRef.current.colIdx === curCell.colIdx
        const ins = insertTextAtCursor(curText, same ? caretRef.current.start : curText.length, same ? caretRef.current.end : curText.length, token)
        commitBlocks(updateFixedTplBlock(curBlocks, tbl.id, (b) => (
          b.kind === 'table' ? updateTableCell(b, curCell.rowIdx, curCell.colIdx, ins.text) : b
        )))
        caretRef.current = { target: 'cell', blockId: tbl.id, rowIdx: curCell.rowIdx, colIdx: curCell.colIdx, start: ins.caret, end: ins.caret }
        restoreFocusCaret(activeFieldRef.current, ins.caret)
        return
      }
    }

    if (curId != null) {
      const blk = curBlocks.find((b) => b.id === curId)
      if (blk != null && (blk.kind === 'paragraph' || blk.kind === 'heading' || blk.kind === 'raw')) {
        const same = caretRef.current.target === 'block' && caretRef.current.blockId === blk.id
        const ins = insertTextAtCursor(blk.text, same ? caretRef.current.start : blk.text.length, same ? caretRef.current.end : blk.text.length, token)
        commitBlocks(updateFixedTplBlock(curBlocks, blk.id, (b) => (
          b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'raw' ? { ...b, text: ins.text } : b
        )))
        caretRef.current = { target: 'block', blockId: blk.id, start: ins.caret, end: ins.caret }
        restoreFocusCaret(activeFieldRef.current, ins.caret)
        return
      }
    }

    const last = curBlocks[curBlocks.length - 1]
    if (last != null && last.kind === 'paragraph') {
      const nextText = last.text + token
      commitBlocks(updateFixedTplBlock(curBlocks, last.id, (b) => (b.kind === 'paragraph' ? { ...b, text: nextText } : b)))
      setActiveBlockId(last.id)
      setActiveCell(null)
      caretRef.current = { target: 'block', blockId: last.id, start: nextText.length, end: nextText.length }
      return
    }
    const created = createDefaultParagraphBlock(token)
    commitBlocks(insertFixedTplBlock(curBlocks, curBlocks.length, created))
    setActiveBlockId(created.id)
    setActiveCell(null)
    caretRef.current = { target: 'block', blockId: created.id, start: token.length, end: token.length }
  }

  const insertBlockNearActive = (block: FixedTplBlock): void => {
    const { blocks: curBlocks, activeBlockId: curId } = stateRef.current
    const activeIdx = curId != null ? curBlocks.findIndex((b) => b.id === curId) : -1
    const insertAt = activeIdx >= 0 ? activeIdx + 1 : curBlocks.length
    commitBlocks(insertFixedTplBlock(curBlocks, insertAt, block))
    setActiveBlockId(block.id)
    setActiveCell(block.kind === 'table' ? { blockId: block.id, rowIdx: 0, colIdx: 0 } : null)
  }

  const openInsertAiModal = (preferNewBlock = false): void => {
    const { blocks: curBlocks, activeBlockId: curId, activeCell: curCell } = stateRef.current
    if (preferNewBlock) {
      setAiModal({ mode: 'insert', target: 'new-block', key: '', guide: '', deps: '' })
      return
    }
    if (curCell != null) {
      setAiModal({
        mode: 'insert',
        target: 'cell',
        blockId: curCell.blockId,
        rowIdx: curCell.rowIdx,
        colIdx: curCell.colIdx,
        key: '',
        guide: '',
        deps: '',
      })
      return
    }
    if (curId != null) {
      const blk = curBlocks.find((b) => b.id === curId)
      if (blk != null && (blk.kind === 'paragraph' || blk.kind === 'heading' || blk.kind === 'raw')) {
        setAiModal({ mode: 'insert', target: 'block', blockId: blk.id, key: '', guide: '', deps: '' })
        return
      }
    }
    setAiModal({ mode: 'insert', target: 'new-block', key: '', guide: '', deps: '' })
  }

  useEffect(() => {
    const hdl: FixedTemplateCanvasHandle = {
      insertToken: insertTokenAtActive,
      insertBlock: insertBlockNearActive,
      openAiModal: openInsertAiModal,
    }
    props.handleRef?.(hdl)
    return () => { props.handleRef?.(null) }
  }, [])

  const openEditInlineAiModal = (
    target: 'block' | 'cell',
    blockId: string,
    aiIndex: number,
    spec: { key: string; guide: string; deps: string[] },
    rowIdx?: number,
    colIdx?: number,
  ): void => {
    setAiModal({
      mode: 'edit',
      target,
      blockId,
      rowIdx,
      colIdx,
      aiIndex,
      key: spec.key,
      guide: spec.guide,
      deps: spec.deps.join(','),
    })
  }

  const confirmAiModal = (): void => {
    if (aiModal == null) return
    const key = aiModal.key.trim()
    if (key === '') return
    const deps = aiModal.deps.split(/[,，]/).map((s) => s.trim()).filter((s) => s !== '')
    const token = formatAiSlotToken(key, aiModal.guide, deps)

    if (aiModal.mode === 'edit' && aiModal.blockId != null && aiModal.aiIndex != null) {
      if (aiModal.target === 'cell' && aiModal.rowIdx != null && aiModal.colIdx != null) {
        commitBlocks(updateFixedTplBlock(blocks, aiModal.blockId, (b) => {
          if (b.kind !== 'table') return b
          const cur = aiModal.rowIdx! < 0 ? (b.headers[aiModal.colIdx!] ?? '') : (b.rows[aiModal.rowIdx!]?.[aiModal.colIdx!] ?? '')
          const rep = replaceInlineAiSlot(cur, aiModal.aiIndex!, { key, guide: aiModal.guide, deps })
          return rep.changed ? updateTableCell(b, aiModal.rowIdx!, aiModal.colIdx!, rep.text) : b
        }))
      } else {
        commitBlocks(updateFixedTplBlock(blocks, aiModal.blockId, (b) => {
          if (b.kind !== 'paragraph' && b.kind !== 'heading' && b.kind !== 'raw') return b
          const rep = replaceInlineAiSlot(b.text, aiModal.aiIndex!, { key, guide: aiModal.guide, deps })
          return rep.changed ? { ...b, text: rep.text } : b
        }))
      }
      setAiModal(null)
      return
    }

    if (aiModal.target === 'new-block') {
      insertBlockNearActive(createDefaultAiBlock(key, aiModal.guide, deps))
      setAiModal(null)
      return
    }

    insertTokenAtActive(token)
    setAiModal(null)
  }

  const deleteAiModalSlot = (): void => {
    if (aiModal == null || aiModal.mode !== 'edit' || aiModal.blockId == null || aiModal.aiIndex == null) return
    if (aiModal.target === 'cell' && aiModal.rowIdx != null && aiModal.colIdx != null) {
      commitBlocks(updateFixedTplBlock(blocks, aiModal.blockId, (b) => {
        if (b.kind !== 'table') return b
        const cur = aiModal.rowIdx! < 0 ? (b.headers[aiModal.colIdx!] ?? '') : (b.rows[aiModal.rowIdx!]?.[aiModal.colIdx!] ?? '')
        const rep = replaceInlineAiSlot(cur, aiModal.aiIndex!, null)
        return rep.changed ? updateTableCell(b, aiModal.rowIdx!, aiModal.colIdx!, rep.text) : b
      }))
    } else {
      commitBlocks(updateFixedTplBlock(blocks, aiModal.blockId, (b) => {
        if (b.kind !== 'paragraph' && b.kind !== 'heading' && b.kind !== 'raw') return b
        const rep = replaceInlineAiSlot(b.text, aiModal.aiIndex!, null)
        return rep.changed ? { ...b, text: rep.text } : b
      }))
    }
    setAiModal(null)
  }

  const renderInlineDisplay = (
    text: string,
    ctx: { target: 'block' | 'cell'; blockId: string; rowIdx?: number; colIdx?: number },
  ): unknown => {
    const tokens = tokenizeFixedTplInline(text)
    if (tokens.length === 0) return h('span', { className: 'sw-ftpl-emptycell' }, '\u00a0')
    let aiSeen = 0
    return tokens.map((tok, idx) => {
      const k = `${ctx.blockId}-${String(ctx.rowIdx ?? 'b')}-${String(ctx.colIdx ?? 0)}-${String(idx)}`
      if (tok.kind === 'br') return h('br', { key: k })
      if (tok.kind === 'text') return tok.text
      if (tok.kind === 'ai') {
        const myAiIdx = aiSeen
        aiSeen += 1
        return h('button', {
          key: k,
          type: 'button',
          className: 'sw-ftpl-aichip',
          title: `点击配置 AI 槽位「${tok.key}」`
            + (tok.guide !== '' ? `\n写作指引：${tok.guide}` : '')
            + (tok.deps.length > 0 ? `\n引用节点：${tok.deps.join(',')}` : ''),
          onClick: (e: MouseEvent) => {
            e.stopPropagation()
            openEditInlineAiModal(ctx.target, ctx.blockId, myAiIdx, {
              key: tok.key,
              guide: tok.guide,
              deps: tok.deps,
            }, ctx.rowIdx, ctx.colIdx)
          },
        }, '✨ AI：' + tok.key)
      }
      const meta = varMap.get(tok.baseKey)
      const label = meta?.label || tok.baseKey
      const curVal = (meta?.currentValue ?? '').trim()
      const hasVal = curVal !== ''
      const hasFb = tok.fallback != null && tok.fallback !== ''
      const filled = hasVal || hasFb
      let shown = ''
      if (props.valueView === 'placeholder') {
        shown = label
      } else if (hasVal) {
        shown = tok.breaks != null && tok.breaks.length > 0 ? applyVarLineBreaks(curVal, tok.breaks) : curVal
      } else if (hasFb) {
        shown = tok.breaks != null && tok.breaks.length > 0 ? applyVarLineBreaks(tok.fallback!, tok.breaks) : tok.fallback!
      } else {
        shown = `〔未填：${label}〕`
      }
      const lines = shown.split('\n')
      const content = lines.length > 1
        ? lines.flatMap((part, pi) => (pi > 0 ? [h('br', { key: `${k}-vbr-${String(pi)}` }), part] : [part]))
        : shown
      return h('span', {
        key: k,
        className: 'sw-ftpl-varpill' + (filled ? '' : ' is-missing') + (props.valueView === 'placeholder' ? ' is-ph' : ''),
        title: `${label} · ${tok.raw}\n当前取值：${hasVal ? curVal : (hasFb ? `（未填，兜底：${tok.fallback}）` : '（未填写）')}`,
      }, content)
    })
  }

  const moveCellFocus = (tbl: FixedTplTableBlock, rowIdx: number, colIdx: number, step: 1 | -1): void => {
    const cols = Math.max(1, tbl.headers.length)
    const totalRows = tbl.rows.length + 1
    const linear = (rowIdx + 1) * cols + colIdx + step
    if (linear < 0 || linear >= totalRows * cols) return
    const nextRow = Math.floor(linear / cols) - 1
    const nextCol = linear % cols
    setActiveCell({ blockId: tbl.id, rowIdx: nextRow, colIdx: nextCol })
    setActiveBlockId(tbl.id)
  }

  const renderBlockToolbar = (b: FixedTplBlock, bi: number, extra: unknown[]): unknown => h('div', {
    className: 'sw-ftpl-bbar',
    onClick: (e: MouseEvent) => e.stopPropagation(),
  },
    ...extra,
    h('span', { className: 'sw-grow' }),
    h('button', {
      type: 'button',
      className: 'sw-ftpl-bact',
      disabled: bi === 0,
      title: '上移该块',
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
      onClick: () => commitBlocks(moveFixedTplBlock(blocks, b.id, -1)),
    }, '↑'),
    h('button', {
      type: 'button',
      className: 'sw-ftpl-bact',
      disabled: bi === blocks.length - 1,
      title: '下移该块',
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
      onClick: () => commitBlocks(moveFixedTplBlock(blocks, b.id, 1)),
    }, '↓'),
    h('button', {
      type: 'button',
      className: 'sw-ftpl-bact danger',
      title: b.kind === 'table' ? '删除整个表格' : '删除该块',
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
      onClick: () => {
        commitBlocks(removeFixedTplBlock(blocks, b.id))
        if (activeBlockId === b.id) setActiveBlockId(null)
        if (activeCell?.blockId === b.id) setActiveCell(null)
      },
    }, b.kind === 'table' ? '删表' : '删除'),
  )

  const renderBlock = (b: FixedTplBlock, bi: number): unknown => {
    const isActive = activeBlockId === b.id

    if (b.kind === 'heading') {
      return h('div', {
        key: b.id,
        className: 'sw-ftpl-blk sw-ftpl-blk-hd' + (isActive ? ' active' : ''),
        onClick: (e: MouseEvent) => { e.stopPropagation(); setActiveBlockId(b.id); setActiveCell(null) },
      },
        isActive
          ? renderBlockToolbar(b, bi, [
            ...([2, 3, 4] as const).map((lv) => h('button', {
              key: 'h' + String(lv),
              type: 'button',
              className: 'sw-ftpl-bact' + (b.level === lv ? ' on' : ''),
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => commitBlocks(updateFixedTplBlock(blocks, b.id, (cur) => (cur.kind === 'heading' ? { ...cur, level: lv } : cur))),
            }, 'H' + String(lv))),
            h('button', {
              key: 'var',
              type: 'button',
              className: 'sw-ftpl-bact',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => props.onRequestInsertVar?.(),
            }, '插字段'),
            h('button', {
              key: 'ai',
              type: 'button',
              className: 'sw-ftpl-bact',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => openInsertAiModal(false),
            }, '✨ 插 AI 槽位'),
          ])
          : null,
        isActive
          ? h('input', {
            ref: (el: HTMLInputElement | null) => { if (isActive) activeFieldRef.current = el },
            type: 'text',
            className: `sw-ftpl-hd-in lv-${String(Math.min(4, Math.max(2, b.level)))}`,
            value: b.text,
            autoFocus: true,
            spellCheck: false,
            placeholder: '输入小节标题…',
            onFocus: (e: { target: HTMLInputElement }) => recordCaret(e.target, { target: 'block', blockId: b.id }),
            onClick: (e: { target: HTMLInputElement }) => recordCaret(e.target, { target: 'block', blockId: b.id }),
            onKeyUp: (e: { target: HTMLInputElement }) => recordCaret(e.target, { target: 'block', blockId: b.id }),
            onSelect: (e: { target: HTMLInputElement }) => recordCaret(e.target, { target: 'block', blockId: b.id }),
            onInput: (e: { target: HTMLInputElement }) => {
              recordCaret(e.target, { target: 'block', blockId: b.id })
              commitBlocks(updateFixedTplBlock(blocks, b.id, (cur) => (cur.kind === 'heading' ? { ...cur, text: e.target.value } : cur)))
            },
          })
          : h('div', { className: `sw-ftpl-hd-view lv-${String(Math.min(4, Math.max(2, b.level)))}` },
            h('span', { className: 'sw-ftpl-hd-tag' }, 'H' + String(b.level)),
            h('span', null, renderInlineDisplay(b.text, { target: 'block', blockId: b.id })),
          ),
      )
    }

    if (b.kind === 'paragraph') {
      const lineCount = Math.max(2, Math.min(8, b.text.split('\n').length + 1))
      return h('div', {
        key: b.id,
        className: 'sw-ftpl-blk sw-ftpl-blk-p' + (isActive ? ' active' : ''),
        onClick: (e: MouseEvent) => { e.stopPropagation(); setActiveBlockId(b.id); setActiveCell(null) },
      },
        isActive
          ? renderBlockToolbar(b, bi, [
            h('span', { key: 'lbl', className: 'sw-ftpl-blbl' }, '段落'),
            h('button', {
              key: 'var',
              type: 'button',
              className: 'sw-ftpl-bact',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => props.onRequestInsertVar?.(),
            }, '插字段'),
            h('button', {
              key: 'ai',
              type: 'button',
              className: 'sw-ftpl-bact',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => openInsertAiModal(false),
            }, '✨ 插 AI 槽位'),
            h('button', {
              key: 'done',
              type: 'button',
              className: 'sw-ftpl-bact',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => setActiveBlockId(null),
            }, '完成'),
          ])
          : null,
        isActive
          ? h('textarea', {
            ref: (el: HTMLTextAreaElement | null) => { if (isActive) activeFieldRef.current = el },
            className: 'sw-ftpl-p-ta',
            rows: lineCount,
            value: b.text,
            autoFocus: true,
            spellCheck: false,
            placeholder: '输入段落正文，使用顶栏「+ 插入 ▾」或上方按钮插入字段变量与 AI 槽位…',
            onFocus: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'block', blockId: b.id }),
            onClick: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'block', blockId: b.id }),
            onKeyUp: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'block', blockId: b.id }),
            onSelect: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'block', blockId: b.id }),
            onInput: (e: { target: HTMLTextAreaElement }) => {
              recordCaret(e.target, { target: 'block', blockId: b.id })
              commitBlocks(updateFixedTplBlock(blocks, b.id, (cur) => (cur.kind === 'paragraph' ? { ...cur, text: e.target.value } : cur)))
            },
          })
          : h('div', { className: 'sw-ftpl-p-view' }, renderInlineDisplay(b.text, { target: 'block', blockId: b.id })),
      )
    }

    if (b.kind === 'aiBlock') {
      return h('div', {
        key: b.id,
        className: 'sw-ftpl-blk sw-ftpl-aicard' + (isActive ? ' active' : ''),
        onClick: (e: MouseEvent) => { e.stopPropagation(); setActiveBlockId(b.id); setActiveCell(null) },
      },
        renderBlockToolbar(b, bi, [
          h('span', { key: 'badge', className: 'sw-ftpl-aibadge' }, '✨ AI 生成块'),
          h('span', { key: 'name', className: 'sw-ftpl-aititle' }, b.key || '未命名槽位'),
          b.deps.length > 0
            ? h('span', { key: 'deps', className: 'sw-ftpl-aideps' }, '引用：' + b.deps.join(','))
            : null,
        ]),
        isActive
          ? h('div', { className: 'sw-ftpl-aiform', onClick: (e: MouseEvent) => e.stopPropagation() },
            h('div', { className: 'sw-ftpl-airow' },
              h('label', { className: 'sw-ftpl-ailbl' },
                h('span', null, '槽位名称'),
                h('input', {
                  type: 'text',
                  className: 'sw-input',
                  value: b.key,
                  placeholder: '如：建设成效分析',
                  onInput: (e: { target: HTMLInputElement }) => commitBlocks(
                    updateFixedTplBlock(blocks, b.id, (cur) => (cur.kind === 'aiBlock' ? { ...cur, key: e.target.value } : cur)),
                  ),
                }),
              ),
              h('label', { className: 'sw-ftpl-ailbl' },
                h('span', null, '引用上游节点 ID（可选，逗号分隔）'),
                h('input', {
                  type: 'text',
                  className: 'sw-input',
                  value: b.deps.join(','),
                  placeholder: '如：u-1,u-2',
                  onInput: (e: { target: HTMLInputElement }) => {
                    const nextDeps = e.target.value.split(/[,，]/).map((s) => s.trim()).filter((s) => s !== '')
                    commitBlocks(
                      updateFixedTplBlock(blocks, b.id, (cur) => (cur.kind === 'aiBlock' ? { ...cur, deps: nextDeps } : cur)),
                    )
                  },
                }),
              ),
            ),
            h('label', { className: 'sw-ftpl-ailbl' },
              h('span', null, '写作指引（派工时自动按此要求生成正文或完整动态 Markdown 表格）'),
              h('textarea', {
                className: 'sw-ftpl-aita',
                rows: 3,
                value: b.guide,
                placeholder: '说明本块需覆盖的要点、数据口径或输出表格结构…',
                onInput: (e: { target: HTMLTextAreaElement }) => commitBlocks(
                  updateFixedTplBlock(blocks, b.id, (cur) => (cur.kind === 'aiBlock' ? { ...cur, guide: e.target.value } : cur)),
                ),
              }),
            ),
          )
          : h('div', { className: 'sw-ftpl-aisummary' },
            b.guide !== '' ? b.guide : '点击编辑写作指引与引用节点（派工时自动生成正文或动态表格）',
          ),
      )
    }

    if (b.kind === 'table') {
      const selRow = activeCell?.blockId === b.id ? activeCell.rowIdx : -1
      const selCol = activeCell?.blockId === b.id ? activeCell.colIdx : -1
      return h('div', {
        key: b.id,
        className: 'sw-ftpl-blk sw-ftpl-blk-tbl' + (isActive ? ' active' : ''),
        onClick: (e: MouseEvent) => { e.stopPropagation(); setActiveBlockId(b.id) },
      },
        isActive
          ? renderBlockToolbar(b, bi, [
            h('span', { key: 'lbl', className: 'sw-ftpl-blbl' }, `表格 ${String(b.rows.length + 1)}×${String(b.headers.length)}`),
            h('button', {
              key: 'add-r',
              type: 'button',
              className: 'sw-ftpl-bact',
              title: '在当前行下方插入一行',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => commitBlocks(updateFixedTplBlock(blocks, b.id, (cur) => (
                cur.kind === 'table' ? addTableRow(cur, selRow >= 0 ? selRow : cur.rows.length - 1) : cur
              ))),
            }, '+ 插行'),
            h('button', {
              key: 'add-c',
              type: 'button',
              className: 'sw-ftpl-bact',
              title: '在当前列右侧插入一列',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => commitBlocks(updateFixedTplBlock(blocks, b.id, (cur) => (
                cur.kind === 'table' ? addTableColumn(cur, selCol >= 0 ? selCol : cur.headers.length - 1) : cur
              ))),
            }, '+ 插列'),
            h('button', {
              key: 'del-r',
              type: 'button',
              className: 'sw-ftpl-bact',
              disabled: b.rows.length <= 1 && b.rows[0]?.every((c) => c === ''),
              title: '删除当前选中数据行（仅剩 1 行时清空内容）',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => {
                const targetRow = selRow >= 0 ? selRow : b.rows.length - 1
                commitBlocks(updateFixedTplBlock(blocks, b.id, (cur) => (
                  cur.kind === 'table' ? removeTableRow(cur, targetRow) : cur
                )))
                if (activeCell?.blockId === b.id && activeCell.rowIdx >= b.rows.length - 1) {
                  setActiveCell({ blockId: b.id, rowIdx: Math.max(0, b.rows.length - 2), colIdx: activeCell.colIdx })
                }
              },
            }, '删行'),
            h('button', {
              key: 'del-c',
              type: 'button',
              className: 'sw-ftpl-bact',
              disabled: b.headers.length <= 1,
              title: '删除当前选中列（至少保留 1 列）',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => {
                const targetCol = selCol >= 0 ? selCol : b.headers.length - 1
                commitBlocks(updateFixedTplBlock(blocks, b.id, (cur) => (
                  cur.kind === 'table' ? removeTableColumn(cur, targetCol) : cur
                )))
                if (activeCell?.blockId === b.id && activeCell.colIdx >= b.headers.length - 1) {
                  setActiveCell({ blockId: b.id, rowIdx: activeCell.rowIdx, colIdx: Math.max(0, b.headers.length - 2) })
                }
              },
            }, '删列'),
            h('button', {
              key: 'var',
              type: 'button',
              className: 'sw-ftpl-bact',
              title: '在当前选中单元格光标处插入变量字段',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => props.onRequestInsertVar?.(),
            }, '插字段'),
            h('button', {
              key: 'ai',
              type: 'button',
              className: 'sw-ftpl-bact',
              title: '在当前选中单元格插入 AI 槽位',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => openInsertAiModal(false),
            }, '✨ 插 AI 槽位'),
          ])
          : null,
        h('div', { className: 'sw-ftpl-tblwrap' },
          h('table', { className: 'sw-ftpl-tbl' },
            h('thead', null,
              h('tr', null,
                ...b.headers.map((hd, ci) => {
                  const editing = activeCell?.blockId === b.id && activeCell.rowIdx === -1 && activeCell.colIdx === ci
                  return h('th', {
                    key: `${b.id}-h-${String(ci)}`,
                    className: editing ? 'is-editing' : '',
                    style: { textAlign: b.aligns[ci] ?? 'left' },
                    onClick: (e: MouseEvent) => {
                      e.stopPropagation()
                      setActiveBlockId(b.id)
                      setActiveCell({ blockId: b.id, rowIdx: -1, colIdx: ci })
                    },
                  },
                    editing
                      ? h('textarea', {
                        ref: (el: HTMLTextAreaElement | null) => { if (editing) activeFieldRef.current = el },
                        className: 'sw-ftpl-cell-ta is-hd',
                        rows: Math.max(1, Math.min(4, hd.split('\n').length)),
                        value: hd,
                        autoFocus: true,
                        spellCheck: false,
                        onFocus: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'cell', blockId: b.id, rowIdx: -1, colIdx: ci }),
                        onClick: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'cell', blockId: b.id, rowIdx: -1, colIdx: ci }),
                        onKeyUp: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'cell', blockId: b.id, rowIdx: -1, colIdx: ci }),
                        onSelect: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'cell', blockId: b.id, rowIdx: -1, colIdx: ci }),
                        onInput: (e: { target: HTMLTextAreaElement }) => {
                          recordCaret(e.target, { target: 'cell', blockId: b.id, rowIdx: -1, colIdx: ci })
                          commitBlocks(updateFixedTplBlock(blocks, b.id, (cur) => (
                            cur.kind === 'table' ? updateTableCell(cur, -1, ci, e.target.value) : cur
                          )))
                        },
                        onKeyDown: (e: KeyboardEvent) => {
                          if (e.key === 'Tab') {
                            e.preventDefault()
                            moveCellFocus(b, -1, ci, e.shiftKey ? -1 : 1)
                          } else if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault()
                            if (b.rows.length > 0) setActiveCell({ blockId: b.id, rowIdx: 0, colIdx: ci })
                            else setActiveCell(null)
                          } else if (e.key === 'Escape') {
                            e.preventDefault()
                            e.stopPropagation()
                            setActiveCell(null)
                          }
                        },
                      })
                      : h('div', { className: 'sw-ftpl-cell-view' }, renderInlineDisplay(hd, { target: 'cell', blockId: b.id, rowIdx: -1, colIdx: ci })),
                  )
                }),
              ),
            ),
            h('tbody', null,
              ...b.rows.map((row, ri) => h('tr', { key: `${b.id}-r-${String(ri)}` },
                ...b.headers.map((_, ci) => {
                  const cellVal = row[ci] ?? ''
                  const editing = activeCell?.blockId === b.id && activeCell.rowIdx === ri && activeCell.colIdx === ci
                  return h('td', {
                    key: `${b.id}-c-${String(ri)}-${String(ci)}`,
                    className: editing ? 'is-editing' : '',
                    style: { textAlign: b.aligns[ci] ?? 'left' },
                    onClick: (e: MouseEvent) => {
                      e.stopPropagation()
                      setActiveBlockId(b.id)
                      setActiveCell({ blockId: b.id, rowIdx: ri, colIdx: ci })
                    },
                  },
                    editing
                      ? h('textarea', {
                        ref: (el: HTMLTextAreaElement | null) => { if (editing) activeFieldRef.current = el },
                        className: 'sw-ftpl-cell-ta',
                        rows: Math.max(1, Math.min(5, cellVal.split('\n').length)),
                        value: cellVal,
                        autoFocus: true,
                        spellCheck: false,
                        placeholder: '输入内容或点「插字段」「✨ 插 AI 槽位」…',
                        onFocus: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'cell', blockId: b.id, rowIdx: ri, colIdx: ci }),
                        onClick: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'cell', blockId: b.id, rowIdx: ri, colIdx: ci }),
                        onKeyUp: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'cell', blockId: b.id, rowIdx: ri, colIdx: ci }),
                        onSelect: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'cell', blockId: b.id, rowIdx: ri, colIdx: ci }),
                        onInput: (e: { target: HTMLTextAreaElement }) => {
                          recordCaret(e.target, { target: 'cell', blockId: b.id, rowIdx: ri, colIdx: ci })
                          commitBlocks(updateFixedTplBlock(blocks, b.id, (cur) => (
                            cur.kind === 'table' ? updateTableCell(cur, ri, ci, e.target.value) : cur
                          )))
                        },
                        onKeyDown: (e: KeyboardEvent) => {
                          if (e.key === 'Tab') {
                            e.preventDefault()
                            moveCellFocus(b, ri, ci, e.shiftKey ? -1 : 1)
                          } else if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault()
                            if (ri + 1 < b.rows.length) setActiveCell({ blockId: b.id, rowIdx: ri + 1, colIdx: ci })
                            else setActiveCell(null)
                          } else if (e.key === 'Escape') {
                            e.preventDefault()
                            e.stopPropagation()
                            setActiveCell(null)
                          }
                        },
                      })
                      : h('div', { className: 'sw-ftpl-cell-view' }, renderInlineDisplay(cellVal, { target: 'cell', blockId: b.id, rowIdx: ri, colIdx: ci })),
                  )
                }),
              )),
            ),
          ),
        ),
      )
    }

    return h('div', {
      key: b.id,
      className: 'sw-ftpl-blk sw-ftpl-rawcard' + (isActive ? ' active' : ''),
      onClick: (e: MouseEvent) => { e.stopPropagation(); setActiveBlockId(b.id); setActiveCell(null) },
    },
      renderBlockToolbar(b, bi, [
        h('span', { key: 'lbl', className: 'sw-ftpl-blbl' }, '原始 Markdown'),
        h('button', {
          key: 'var',
          type: 'button',
          className: 'sw-ftpl-bact',
          onMouseDown: (e: MouseEvent) => e.preventDefault(),
          onClick: () => props.onRequestInsertVar?.(),
        }, '插字段'),
      ]),
      h('textarea', {
        ref: (el: HTMLTextAreaElement | null) => { if (isActive) activeFieldRef.current = el },
        className: 'sw-ftpl-raw-ta',
        rows: Math.max(2, Math.min(10, b.text.split('\n').length)),
        value: b.text,
        spellCheck: false,
        onFocus: (e: { target: HTMLTextAreaElement }) => {
          setActiveBlockId(b.id)
          setActiveCell(null)
          recordCaret(e.target, { target: 'block', blockId: b.id })
        },
        onClick: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'block', blockId: b.id }),
        onKeyUp: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'block', blockId: b.id }),
        onSelect: (e: { target: HTMLTextAreaElement }) => recordCaret(e.target, { target: 'block', blockId: b.id }),
        onInput: (e: { target: HTMLTextAreaElement }) => {
          recordCaret(e.target, { target: 'block', blockId: b.id })
          commitBlocks(updateFixedTplBlock(blocks, b.id, (cur) => (cur.kind === 'raw' ? { ...cur, text: e.target.value } : cur)))
        },
      }),
    )
  }

  return h('div', {
    className: 'sw-ftpl-paper-inner',
    onClick: () => { setActiveBlockId(null); setActiveCell(null) },
  },
    aiModal != null
      ? h('div', {
        className: 'sw-ftpl-aimodal',
        role: 'dialog',
        'aria-label': '配置 AI 槽位',
        onClick: (e: MouseEvent) => e.stopPropagation(),
      },
        h('div', { className: 'sw-ftpl-aimodal-h' },
          h('strong', null, aiModal.mode === 'edit' ? '编辑 AI 槽位' : (aiModal.target === 'new-block' ? '新建 ✨ AI 生成块' : '插入行内 / 单元格 AI 槽位')),
          h('span', { className: 'sw-dim', style: { fontSize: '12px' } }, '派工时自动按槽位由只读 AI 填充并保护表格骨架'),
        ),
        h('div', { className: 'sw-ftpl-airow' },
          h('label', { className: 'sw-ftpl-ailbl' },
            h('span', null, '槽位名称（必填）'),
            h('input', {
              type: 'text',
              className: 'sw-input',
              autoFocus: true,
              value: aiModal.key,
              placeholder: '如：核心要点 / 风险评估',
              onInput: (e: { target: HTMLInputElement }) => setAiModal((prev) => (prev != null ? { ...prev, key: e.target.value } : null)),
            }),
          ),
          h('label', { className: 'sw-ftpl-ailbl' },
            h('span', null, '引用上游节点 ID（可选）'),
            h('input', {
              type: 'text',
              className: 'sw-input',
              value: aiModal.deps,
              placeholder: '如：u-1,u-2',
              onInput: (e: { target: HTMLInputElement }) => setAiModal((prev) => (prev != null ? { ...prev, deps: e.target.value } : null)),
            }),
          ),
        ),
        h('label', { className: 'sw-ftpl-ailbl' },
          h('span', null, '写作指引（可选）'),
          h('textarea', {
            className: 'sw-ftpl-aita',
            rows: 2,
            value: aiModal.guide,
            placeholder: '简述本槽位要生成的内容要点与口径…',
            onInput: (e: { target: HTMLTextAreaElement }) => setAiModal((prev) => (prev != null ? { ...prev, guide: e.target.value } : null)),
          }),
        ),
        h('div', { className: 'sw-ftpl-aimodal-f' },
          aiModal.mode === 'edit'
            ? h('button', {
              type: 'button',
              className: 'sw-mini danger',
              onClick: deleteAiModalSlot,
            }, '移除该槽位')
            : null,
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => setAiModal(null),
          }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-mini pri',
            disabled: aiModal.key.trim() === '',
            onClick: confirmAiModal,
          }, aiModal.mode === 'edit' ? '保存修改' : '确认插入'),
        ),
      )
      : null,

    blocks.length === 0
      ? h('div', { className: 'sw-ftpl-empty', onClick: (e: MouseEvent) => e.stopPropagation() },
        h('div', { className: 'sw-ftpl-empty-t' }, '当前固定模板为空，选择下方内容块开始编排'),
        h('div', { className: 'sw-ftpl-empty-sub' }, '底层自动生成标准章节 Markdown，支持字段变量实时联动与表格单元格 AI 槽位安全填充'),
        h('div', { className: 'sw-ftpl-empty-acts' },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => insertBlockNearActive(createDefaultParagraphBlock('')),
          }, '+ 添加段落'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => insertBlockNearActive(createDefaultTableBlock()),
          }, '+ 添加表格'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => openInsertAiModal(true),
          }, '+ ✨ 添加 AI 生成块'),
        ),
      )
      : h('div', { className: 'sw-ftpl-list' },
        ...blocks.map((b, bi) => renderBlock(b, bi)),
      ),

    // 纸面底部轻量快捷添加条（对齐封面/配套材料 .sw-cov-pageadd）
    blocks.length > 0
      ? h('div', {
        className: 'sw-cov-pageadd sw-ftpl-pageadd',
        onClick: (e: MouseEvent) => e.stopPropagation(),
      },
        h('button', {
          type: 'button',
          className: 'sw-cov-edbtn',
          onClick: () => insertBlockNearActive(createDefaultParagraphBlock('')),
        }, '+ 段落'),
        h('button', {
          type: 'button',
          className: 'sw-cov-edbtn',
          onClick: () => insertBlockNearActive(createDefaultHeadingBlock(3, '小节标题')),
        }, '+ 小节标题'),
        h('button', {
          type: 'button',
          className: 'sw-cov-edbtn',
          onClick: () => insertBlockNearActive(createDefaultTableBlock()),
        }, '+ 表格'),
        h('button', {
          type: 'button',
          className: 'sw-cov-edbtn',
          onClick: () => openInsertAiModal(true),
        }, '+ ✨ AI 生成块'),
      )
      : null,
  )
}
