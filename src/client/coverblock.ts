/**
 * 封面 A4 渲染直编组件（方案 A 块级就地编辑）+ 纯解析函数再导出。
 *
 * 复用 `src/client/coverparse.ts` 的无损块级解析与切片补丁，
 * 在 1:1 仿真 A4 纸张上直接点选修改文字/样式/对齐/占位变量/空行/表格/图片/分页，
 * 同时利用 `POST /cover/preview` 返回的 `previewLines` 展示解析后的图片 URL 与变量替换效果。
 */
import { createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { parseTableMerges } from '../tablemerge.js'
import type { DocFormatRecord } from '../formatlib.js'
import { RibbonPlaceholderBar } from './unified-toolbar.js'
import { useFormatPainter } from './editor-format-painter.js'
import { API, apiPost } from './http.js'
import { contentMediaUrl } from './mdview.js'
import type { UnifiedTableGridHandle } from './table-editor.js'
import { clampCtxMenuPos } from './ctxmenu-pos.js'
import { coverAlignLabel, createCoverVarResolver, deleteCoverBlockSlice, hasLiveCoverValues, insertCoverBlockAfter, insertCoverDirectiveAround, insertCoverParagraphAround, insertTokenAtCaret, parseCoverBlocks, replaceCoverBlockSlice, serializeAiSlotToken, serializeCoverBlock, type CoverBlock, type CoverImageBlock, type CoverSplitOriginRecord, type CoverTableBlock } from './coverparse.js'
import type { CoverPreviewCellLite, CoverPreviewLineLite } from './cover-render.js'
import { buildRenderHints, type CoverChapterOptionLite, type CoverEditorCommandHandle, type CoverLiveEditableHandle, type ProjectFormCatalogLite, splitBlocksIntoPages } from './coverblock-live.js'
import { CoverInteractivePage } from './coverblock-page.js'

export {
  coverAlignLabel,
  createCoverVarResolver,
  deleteCoverBlockSlice,
  findAdjacentCoverFigureCaptionIdx,
  findCoverTableCaptionAboveIdx,
  hasLiveCoverValues,
  insertCoverBlockAfter,
  insertCoverBlockBefore,
  insertCoverDirectiveAround,
  insertCoverParagraphAround,
  moveCoverBlock,
  parseAiSlotToken,
  parseCoverBlocks,
  removeCoverDirectiveBlockSmart,
  replaceCoverBlockSlice,
  resolveCoverFigureCaptionAction,
  resolveCoverTableCaptionAction,
  serializeAiSlotToken,
  serializeCoverBlock,
  serializeLiveTokensToMd,
  tokenizeCoverLiveText,
  type CoverAiBlock,
  type CoverAiSlotBlock,
  type CoverBlankBlock,
  type CoverBlock,
  type CoverBlockAlign,
  type CoverBlockBase,
  type CoverBlockImageRole,
  type CoverBlockMargins,
  type CoverBlockOrientation,
  type CoverCaptionActionResult,
  type CoverLiveToken,
  type CoverMarginsBlock,
  type CoverCaptionBlock,
  type CoverFormTableBlock,
  type CoverHeadingBlock,
  type CoverImageBlock,
  type CoverOrientationBlock,
  type CoverPageBreakBlock,
  type CoverSplitOriginRecord,
  type CoverTableBlock,
  type CoverTableStyle,
  type CoverTextBlock,
} from './coverparse.js'
export type { CoverPreviewCellLite, CoverPreviewLineLite }
export type {
  CoverChapterOptionLite,
  CoverEditorCommandHandle,
  CoverLiveEditableHandle,
  FormFieldCatalogLite,
  FormTableCatalogLite,
  ProjectFormCatalogLite,
} from './coverblock-live.js'


export function CoverInteractivePreview(props: {
  md: string
  onChange: (nextMd: string) => void
  previewLines?: CoverPreviewLineLite[]
  onEditTable: (block: CoverTableBlock) => void
  onActiveBlockChange?: (blockId: string | null) => void
  editorCmdRef?: { current: CoverEditorCommandHandle | null }
  fitMode?: 'page' | 'width'
  format?: DocFormatRecord | null
  formCatalog?: ProjectFormCatalogLite | null
  renderMode?: 'values' | 'placeholder'
  chapters?: CoverChapterOptionLite[]
  aiSlotValues?: Record<string, string>
  aiGeneratingKeys?: string[]
  enableAiBlock?: boolean
  onRegenerateAiSlot?: (slot: { key: string; prompt: string; deps: string[] }) => void
  onUpdateAiSlotValue?: (key: string, value: string) => void
  onToast?: (msg: string) => void
  toolbarPortalTarget?: HTMLElement | null
  /** 可选：项目目录（传入后图片工具栏支持「替换图」直接上传至项目媒体目录） */
  dir?: string
  /** 可选：上传图片命名分组前缀（默认 'cover'） */
  uploadId?: string
  /** 可选：自定义图片上传回调（返回相对路径 relPath；未传且提供了 dir 时默认走 POST /unit/editor-image） */
  onUploadImage?: (file: File) => Promise<string | null>
}): unknown {
  const deskRef = useRef<HTMLDivElement | null>(null)
  const formatPainter = useFormatPainter()
  const [imgBusy, setImgBusy] = useState(false)
  const [uploadedImgUrls, setUploadedImgUrls] = useState<Map<string, string>>(() => new Map())
  const splitOriginRef = useRef<CoverSplitOriginRecord[]>([])
  const activeTextAreaRef = useRef<HTMLTextAreaElement | null>(null)
  const activeTextSelRef = useRef<{ blockId: string; start: number; end: number } | null>(null)
  const activeLiveEditRef = useRef<CoverLiveEditableHandle | null>(null)
  const activeLiveSelRef = useRef<{ blockId: string; start: number; end: number } | null>(null)
  const activeTableCmdRef = useRef<UnifiedTableGridHandle | null>(null)
  const initialCaretRef = useRef<'start' | 'end' | number>('end')
  const [deskSize, setDeskSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [activeId, setActiveIdRaw] = useState<string | null>(null)
  const [blockCtxMenu, setBlockCtxMenu] = useState<{
    x: number
    y: number
    block: CoverBlock
    pageLandscape: boolean
    selectedText: string
  } | null>(null)
  const blockCtxMenuRef = useRef<HTMLDivElement | null>(null)
  const [localToast, setLocalToast] = useState<string | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const renderInBodyPortal = (node: unknown): unknown => (
    typeof document !== 'undefined' && document.body != null ? createPortal(node as any, document.body) : node
  )
  const triggerToast = (msg: string): void => {
    if (props.onToast != null) {
      props.onToast(msg)
      return
    }
    setLocalToast(msg)
    if (toastTimerRef.current != null) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => { setLocalToast(null) }, 2600)
  }
  useEffect(() => () => {
    if (toastTimerRef.current != null) clearTimeout(toastTimerRef.current)
  }, [])
  useEffect(() => {
    setUploadedImgUrls((prev) => (prev.size === 0 ? prev : new Map()))
    setActiveIdRaw(null)
    setBlockCtxMenu(null)
  }, [props.dir, props.uploadId])
  useLayoutEffect(() => {
    if (blockCtxMenu == null) return
    const el = blockCtxMenuRef.current
    if (el == null) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const next = clampCtxMenuPos(blockCtxMenu.x, blockCtxMenu.y, Math.ceil(rect.width), Math.ceil(rect.height))
    if (next.left !== blockCtxMenu.x || next.top !== blockCtxMenu.y) {
      setBlockCtxMenu((cur) => (cur == null ? null : { ...cur, x: next.left, y: next.top }))
    }
  }, [blockCtxMenu])
  useEffect(() => {
    if (blockCtxMenu == null || typeof window === 'undefined') return
    const onDown = (ev: MouseEvent): void => {
      const t = ev.target as HTMLElement | null
      if (t?.closest?.('.sw-be-ctx') == null) setBlockCtxMenu(null)
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') setBlockCtxMenu(null)
    }
    const onScroll = (): void => setBlockCtxMenu(null)
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [blockCtxMenu != null])
  const handleBlockContextMenu = (e: MouseEvent, block: CoverBlock, pageLandscape: boolean): void => {
    if (e.defaultPrevented) return
    e.preventDefault()
    e.stopPropagation()
    const sel = typeof window !== 'undefined' ? String(window.getSelection?.()?.toString() ?? '').trim() : ''
    const pos = clampCtxMenuPos(e.clientX, e.clientY, 224, 360)
    setBlockCtxMenu({ x: pos.left, y: pos.top, block, pageLandscape, selectedText: sel })
  }
  const blocks = useMemo(() => parseCoverBlocks(props.md), [props.md])

  const setActiveId = (
    id: string | null,
    initialCaret: 'start' | 'end' | number = 'end',
    skipEmptyNormalize = false,
  ): void => {
    let nextId = id
    // 失焦或切换块时，若原活动普通段落已留空（用户按回车或工具栏留出空行），一律稳定序列化为【封面空行】
    // 显式删除 / Backspace 合并 / 拆段切块时传 skipEmptyNormalize=true，避免覆盖已有修改
    if (!skipEmptyNormalize && activeId != null && activeId !== id) {
      const prev = blocks.find((b) => b.id === activeId)
      if (prev != null && prev.kind === 'text' && prev.text.trim() === '') {
        const targetBefore = id != null ? (blocks.find((b) => b.id === id) ?? null) : null
        const blankSlice = serializeCoverBlock({
          kind: 'blank',
          id: prev.id,
          start: prev.start,
          end: prev.end,
          raw: prev.raw,
          count: 1,
          extraModifiers: [],
          ...(prev.spaceBefore != null ? { spaceBefore: prev.spaceBefore } : {}),
          ...(prev.spaceAfter != null ? { spaceAfter: prev.spaceAfter } : {}),
          ...(prev.lineSpacing != null ? { lineSpacing: prev.lineSpacing } : {}),
        })
        const nextMd = replaceCoverBlockSlice(props.md, prev, blankSlice)
        if (nextMd !== props.md) {
          if (targetBefore != null) {
            const delta = nextMd.length - props.md.length
            const shiftedStart = targetBefore.start > prev.start ? targetBefore.start + delta : targetBefore.start
            const nextBlocks = parseCoverBlocks(nextMd)
            const remapped = nextBlocks.find((nb) => nb.kind === targetBefore.kind && nb.start === shiftedStart)
              ?? nextBlocks.find((nb) => nb.kind === targetBefore.kind && nb.raw === targetBefore.raw)
            nextId = remapped?.id ?? null
          }
          props.onChange(nextMd)
        }
      }
    }
    initialCaretRef.current = initialCaret
    setActiveIdRaw(nextId)
    props.onActiveBlockChange?.(nextId)
  }
  const fitMode = props.fitMode ?? 'width'
  const pages = useMemo(() => splitBlocksIntoPages(blocks), [blocks])
  const hints = useMemo(() => buildRenderHints(props.previewLines), [props.previewLines])
  const hasLiveValues = useMemo(() => hasLiveCoverValues(props.formCatalog), [props.formCatalog])
  const isLiveMode = props.renderMode === 'placeholder'
    ? false
    : (props.renderMode === 'values' ? true : hasLiveValues)
  const varResolver = useMemo(() => createCoverVarResolver(props.formCatalog), [props.formCatalog])

  const tableHintMap = useMemo(() => {
    const tblMap = new Map<string, CoverPreviewLineLite>()
    let tbli = 0
    for (const b of blocks) {
      if (b.kind === 'table' || b.kind === 'formTable') {
        const rendered = hints.tableRendered[tbli]
        if (rendered != null) tblMap.set(b.id, rendered)
        tbli += 1
      }
    }
    return tblMap
  }, [blocks, hints])

  // 暴露给外层唯一「+ 插入 ▾」的受控命令句柄：精准感知当前焦点块/文本光标/表格单元格，彻底消除插入错乱
  const selectInsertedBlockAfter = (nextMd: string, insertAfterOffset: number): void => {
    const nextBlocks = parseCoverBlocks(nextMd)
    const hit = nextBlocks.find((nb) => nb.start >= insertAfterOffset) ?? nextBlocks[nextBlocks.length - 1]
    if (hit != null && hit.kind !== 'blank' && hit.kind !== 'pagebreak' && hit.kind !== 'orientation' && hit.kind !== 'margins') {
      setActiveId(hit.id, 'end')
    }
  }

  const cmdHandle: CoverEditorCommandHandle = {
    insertFormField: (key, label) => {
      const token = '{{' + key + '}}'
      const cur = activeId != null ? (blocks.find((b) => b.id === activeId) ?? null) : null
      // 1) 表格单元格激活：直接插入活动单元格光标处
      if (cur != null && cur.kind === 'table' && activeTableCmdRef.current != null) {
        activeTableCmdRef.current.insertTextAtActiveCell(token)
        return
      }
      // 2) 文本 / 标题 / 题注块激活
      if (cur != null && (cur.kind === 'text' || cur.kind === 'heading' || cur.kind === 'figureCaption' || cur.kind === 'tableCaption')) {
        if (isLiveMode) {
          if (activeLiveEditRef.current != null) {
            activeLiveEditRef.current.insertTokenAtCaret(token)
            return
          }
          const savedSel = activeLiveSelRef.current?.blockId === cur.id ? activeLiveSelRef.current : null
          const s = savedSel?.start ?? cur.text.length
          const e = savedSel?.end ?? cur.text.length
          const ins = insertTokenAtCaret(cur.text, s, e, token)
          activeLiveSelRef.current = { blockId: cur.id, start: ins.caret, end: ins.caret }
          props.onChange(replaceCoverBlockSlice(props.md, cur, serializeCoverBlock({ ...cur, text: ins.text })))
          return
        }
        const ta = activeTextAreaRef.current
        const curText = ta != null ? ta.value : cur.text
        const liveSel = ta != null && typeof ta.selectionStart === 'number' && typeof ta.selectionEnd === 'number' && document.activeElement === ta
        const savedSel = activeTextSelRef.current?.blockId === cur.id ? activeTextSelRef.current : null
        const s = liveSel ? (ta.selectionStart as number) : (savedSel?.start ?? curText.length)
        const e = liveSel ? (ta.selectionEnd as number) : (savedSel?.end ?? curText.length)
        const ins = insertTokenAtCaret(curText, s, e, token)
        activeTextSelRef.current = { blockId: cur.id, start: ins.caret, end: ins.caret }
        props.onChange(replaceCoverBlockSlice(props.md, cur, serializeCoverBlock({ ...cur, text: ins.text })))
        if (ta != null && typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (activeTextAreaRef.current != null) {
              activeTextAreaRef.current.focus({ preventScroll: true })
              try { activeTextAreaRef.current.setSelectionRange(ins.caret, ins.caret) } catch { /* ignore */ }
            }
          })
        }
        return
      }
      // 3) 无激活文本/表格块：追加到文档末尾（规范段落）并自动选中
      const snippet = '【段落】' + label + '：' + token
      const baseEnd = cur != null ? cur.end : props.md.length
      const nextMd = insertCoverBlockAfter(props.md, cur, snippet)
      props.onChange(nextMd)
      selectInsertedBlockAfter(nextMd, baseEnd)
    },
    insertPageDirective: (directive) => {
      const cur = activeId != null ? (blocks.find((b) => b.id === activeId) ?? null) : null
      if (cur != null && (cur.kind === 'text' || cur.kind === 'heading')) {
        const val = isLiveMode
          ? (activeLiveEditRef.current?.getRawValue() ?? cur.text)
          : (activeTextAreaRef.current?.value ?? cur.text)
        const pos = isLiveMode
          ? (activeLiveEditRef.current?.getRawSelection()?.start ?? (activeLiveSelRef.current?.blockId === cur.id ? activeLiveSelRef.current.start : null))
          : (activeTextAreaRef.current != null && typeof activeTextAreaRef.current.selectionStart === 'number'
            ? activeTextAreaRef.current.selectionStart
            : null)
        if (pos != null) {
          if (pos > 0 && pos < val.length) {
            const beforeText = val.slice(0, pos)
            const afterText = val.slice(pos)
            splitOriginRef.current.push({ beforeTrim: beforeText.trim(), afterTrim: afterText.trim() })
            if (splitOriginRef.current.length > 50) splitOriginRef.current.shift()
            const beforeMd = serializeCoverBlock({ ...cur, text: beforeText })
            const afterMd = serializeCoverBlock({ ...cur, text: afterText })
            const eol = props.md.includes('\r\n') ? '\r\n' : '\n'
            props.onChange(replaceCoverBlockSlice(props.md, cur, beforeMd + eol + directive + eol + afterMd))
            setActiveId(null)
            return
          }
          if (pos === 0 && val.length > 0) {
            const eol = props.md.includes('\r\n') ? '\r\n' : '\n'
            const synced = serializeCoverBlock({ ...cur, text: val })
            props.onChange(replaceCoverBlockSlice(props.md, cur, directive + eol + synced))
            setActiveId(null)
            return
          }
          if (val !== cur.text) {
            const eol = props.md.includes('\r\n') ? '\r\n' : '\n'
            const synced = serializeCoverBlock({ ...cur, text: val })
            props.onChange(replaceCoverBlockSlice(props.md, cur, synced + eol + directive))
            setActiveId(null)
            return
          }
        }
      }
      props.onChange(insertCoverBlockAfter(props.md, cur, directive))
      setActiveId(null)
    },
    insertBlock: (kind, payload) => {
      let baseMd = props.md
      let cur = activeId != null ? (blocks.find((b) => b.id === activeId) ?? null) : null
      // 先同步当前编辑框内尚未落盘的最新文字，避免插入新块丢字
      if (cur != null && (cur.kind === 'text' || cur.kind === 'heading' || cur.kind === 'figureCaption' || cur.kind === 'tableCaption')) {
        const latestText = isLiveMode
          ? (activeLiveEditRef.current?.getRawValue() ?? cur.text)
          : (activeTextAreaRef.current != null ? activeTextAreaRef.current.value.replace(/\r\n?/g, '\n') : cur.text)
        if (latestText !== cur.text) {
          const syncedSlice = serializeCoverBlock({ ...cur, text: latestText })
          baseMd = replaceCoverBlockSlice(baseMd, cur, syncedSlice)
          const reparsed = parseCoverBlocks(baseMd)
          cur = reparsed.find((nb) => nb.start === cur!.start && nb.kind === cur!.kind) ?? cur
        }
      }
      const inheritedAlign = cur != null && ('align' in cur) && cur.align != null ? cur.align : undefined
      let snippet = ''
      if (kind === 'paragraph') {
        snippet = '【段落' + (inheritedAlign != null ? '|' + coverAlignLabel(inheritedAlign) : '') + '】'
      } else if (kind === 'heading') {
        snippet = '【标题1】新标题'
      } else if (kind === 'table') {
        snippet = '【封面表格|全网格】\n| 列1 | 列2 |\n| :-- | :-- |\n|  |  |'
      } else if (kind === 'blank') {
        snippet = '【封面空行】'
      } else if (kind === 'figureCaption') {
        snippet = '【图注】图 1 示例图注'
      } else if (kind === 'tableCaption') {
        snippet = '【表注】表 1 示例表注'
      } else if (kind === 'formTable') {
        snippet = '【动态表格|全网格】' + (payload ?? '')
      } else if (kind === 'ai') {
        snippet = payload ?? serializeAiSlotToken('AI段落', '请结合项目资料与依赖章节，撰写本块正文内容。', [])
      }
      if (snippet === '') return
      const afterOffset = cur != null ? cur.end : baseMd.length
      const nextMd = insertCoverBlockAfter(baseMd, cur, snippet)
      props.onChange(nextMd)
      selectInsertedBlockAfter(nextMd, afterOffset)
    },
  }

  if (props.editorCmdRef != null) {
    props.editorCmdRef.current = cmdHandle
  }
  useEffect(() => {
    if (props.editorCmdRef == null) return
    return () => {
      if (props.editorCmdRef != null) props.editorCmdRef.current = null
    }
  }, [props.editorCmdRef])

  useLayoutEffect(() => {
    const measureDesk = (): void => {
      const el = deskRef.current
      if (el == null) return
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
      const padL = cs != null ? Number.parseFloat(cs.paddingLeft) || 0 : 0
      const padR = cs != null ? Number.parseFloat(cs.paddingRight) || 0 : 0
      const innerW = Math.max(0, el.clientWidth - padL - padR)
      const scrollHost = el.closest('.sw-covlib-canvas') ?? el.parentElement
      const availH = scrollHost != null ? scrollHost.clientHeight : 0
      if (innerW > 0) {
        setDeskSize((prev) => (prev.w === innerW && prev.h === availH ? prev : { w: innerW, h: availH }))
      }
    }
    measureDesk()
    const el = deskRef.current
    if (el == null || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measureDesk)
    ro.observe(el)
    const host = el.closest('.sw-covlib-canvas') ?? el.parentElement
    if (host != null && host !== el) ro.observe(host)
    return () => ro.disconnect()
  }, [])

  const activeEditableBlock = useMemo(() => {
    if (activeId == null) return null
    const hit = blocks.find((b) => b.id === activeId)
    if (hit == null) return null
    if (hit.kind === 'blank' || hit.kind === 'pagebreak' || hit.kind === 'orientation' || hit.kind === 'margins') return null
    return hit
  }, [blocks, activeId])

  const placeholderPortal = props.toolbarPortalTarget != null && activeEditableBlock == null
    ? createPortal(
      h(RibbonPlaceholderBar, {
        hideDocActions: true,
        hint: '点击下方纸面中的段落、标题、表格或图片开始编辑',
      }),
      props.toolbarPortalTarget,
    )
    : null

  const toastPortal = localToast != null && typeof document !== 'undefined'
    ? createPortal(h('div', { className: 'sw-cov-livetoast', role: 'status' }, localToast), document.body)
    : null

  const blockCtxPortal = blockCtxMenu != null
    ? renderInBodyPortal((() => {
      const b = blockCtxMenu.block
      const curIsLand = blockCtxMenu.pageLandscape
      const selText = blockCtxMenu.selectedText
      const runDirective = (beforeDir: string | undefined, afterDir: string | undefined, toastMsg: string): void => {
        setBlockCtxMenu(null)
        const nextMd = insertCoverDirectiveAround(props.md, b, beforeDir, afterDir)
        if (nextMd !== props.md) props.onChange(nextMd)
        triggerToast(toastMsg)
      }
      const runInsertPara = (where: 'before' | 'after'): void => {
        setBlockCtxMenu(null)
        const res = insertCoverParagraphAround(props.md, b, where)
        props.onChange(res.md)
        const inserted = parseCoverBlocks(res.md).find((x) => x.start === res.insertOffset)
        if (inserted != null) setActiveId(inserted.id, 'start', true)
      }
      const runRotateImg = (delta: 90 | 270): void => {
        setBlockCtxMenu(null)
        if (b.kind !== 'image') return
        const nextRot = (((b.rotate ?? 0) + delta) % 360) as 0 | 90 | 180 | 270
        const nextMd = replaceCoverBlockSlice(props.md, b, serializeCoverBlock({ ...b, rotate: nextRot === 0 ? undefined : nextRot }))
        props.onChange(nextMd)
        triggerToast(nextRot === 0 ? '已复位图片方向（0°）' : '已旋转图片至 ' + String(nextRot) + '°')
      }
      return h('div', {
        ref: blockCtxMenuRef,
        className: 'sw-be-ctx',
        role: 'menu',
        style: { left: String(blockCtxMenu.x) + 'px', top: String(blockCtxMenu.y) + 'px' },
        onMouseDown: (ev: { stopPropagation(): void }) => ev.stopPropagation(),
      },
        selText !== ''
          ? h('button', {
            key: 'ctx-copy',
            type: 'button',
            role: 'menuitem',
            className: 'sw-be-ctx-item',
            onClick: () => {
              setBlockCtxMenu(null)
              if (typeof navigator !== 'undefined' && navigator.clipboard != null) {
                void navigator.clipboard.writeText(selText).then(() => triggerToast('已复制选中文字'))
              }
            },
          }, '复制选中文字')
          : null,
        selText !== '' ? h('div', { key: 'sep-copy', className: 'sw-ctxsep', role: 'separator' }) : null,
        b.kind === 'image'
          ? [
            h('button', {
              key: 'ctx-rot-l',
              type: 'button',
              role: 'menuitem',
              className: 'sw-be-ctx-item',
              onClick: () => runRotateImg(270),
            }, '↺ 左旋 90°'),
            h('button', {
              key: 'ctx-rot-r',
              type: 'button',
              role: 'menuitem',
              className: 'sw-be-ctx-item',
              onClick: () => runRotateImg(90),
            }, '↻ 右旋 90°'),
            h('div', { key: 'sep-rot', className: 'sw-ctxsep', role: 'separator' }),
          ]
          : null,
        h('button', {
          key: 'ctx-ins-before',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runInsertPara('before'),
        }, '↑ 在上方插入段落'),
        h('button', {
          key: 'ctx-ins-after',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runInsertPara('after'),
        }, '↓ 在下方插入段落'),
        h('div', { key: 'sep-sec', className: 'sw-ctxsep', role: 'separator' }),
        h('button', {
          key: 'ctx-pb-before',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runDirective('【封面分页】', undefined, '已在此块前插入分页'),
        }, '⤓ 在此块前插入分页'),
        h('button', {
          key: 'ctx-pb-after',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runDirective(undefined, '【封面分页】', '已在此块后插入分页'),
        }, '⤓ 在此块后插入分页'),
        h('button', {
          key: 'ctx-solo',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runDirective('【封面分页】', '【封面分页】', '已将本块设为单独一页'),
        }, '✂ 将本块单独一页'),
        h('button', {
          key: 'ctx-solo-ori',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runDirective(
            curIsLand ? '【封面分页|纵向】' : '【封面分页|横向】',
            curIsLand ? '【封面分页|横向】' : '【封面分页|纵向】',
            curIsLand ? '已将本块设为单独纵向页' : '已将本块设为单独横向页',
          ),
        }, curIsLand ? '⇄ 本块单独纵向页' : '⇄ 本块单独横向页'),
        h('button', {
          key: 'ctx-switch-ori',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runDirective(
            curIsLand ? '【封面分页|纵向】' : '【封面分页|横向】',
            undefined,
            curIsLand ? '已从此处切为纵向页' : '已从此处切为横向页',
          ),
        }, curIsLand ? '⇄ 从此处切为纵向页' : '⇄ 从此处切为横向页'),
        h('div', { key: 'sep-del', className: 'sw-ctxsep', role: 'separator' }),
        h('button', {
          key: 'ctx-del',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item danger',
          onClick: () => {
            setBlockCtxMenu(null)
            props.onChange(deleteCoverBlockSlice(props.md, b))
            setActiveId(null, 'end', true)
            triggerToast('已删除本块')
          },
        }, '🗑 删除本块'),
      )
    })())
    : null

  const canUploadImage = props.onUploadImage != null || (props.dir != null && props.dir.trim() !== '')
  const mergedImageUrls = useMemo(() => {
    if (uploadedImgUrls.size === 0) return hints.imageUrls
    const activePaths = new Set<string>()
    for (const b of blocks) {
      if (b.kind !== 'image') continue
      const norm = b.path.trim().replace(/\\/g, '/')
      if (norm === '') continue
      activePaths.add(norm)
      const base = norm.replace(/^.*\//, '')
      if (base !== '') activePaths.add(base)
    }
    const next = new Map(hints.imageUrls)
    for (const [k, v] of uploadedImgUrls.entries()) {
      const normK = k.trim().replace(/\\/g, '/')
      if (!activePaths.has(normK)) continue
      if (!next.has(k)) next.set(k, v)
    }
    return next
  }, [blocks, hints.imageUrls, uploadedImgUrls])

  const handleReplaceImage = async (file: File, target: CoverImageBlock): Promise<void> => {
    if (!canUploadImage || imgBusy) return
    setImgBusy(true)
    try {
      let relPath: string | null = null
      if (props.onUploadImage != null) {
        relPath = await props.onUploadImage(file)
      } else if (props.dir != null && props.dir.trim() !== '') {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const fr = new FileReader()
          fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : '')
          fr.onerror = () => reject(new Error('读取图片文件失败'))
          fr.readAsDataURL(file)
        })
        const res = await apiPost<{ ok?: boolean; relPath?: string; error?: string }>(API + '/unit/editor-image', {
          dialog: props.dir,
          id: (props.uploadId ?? '').trim() || 'cover',
          data: dataUrl,
        })
        if (res.ok !== true || typeof res.relPath !== 'string' || res.relPath.trim() === '') {
          throw new Error(String(res.error ?? '上传图片失败'))
        }
        relPath = res.relPath.trim()
      }
      if (relPath == null || relPath.trim() === '') return
      const nextMd = replaceCoverBlockSlice(props.md, target, serializeCoverBlock({ ...target, path: relPath }))
      props.onChange(nextMd)
      const previewUrl = props.dir != null && props.dir.trim() !== ''
        ? contentMediaUrl(props.dir, relPath, Date.now())
        : (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : '')
      if (previewUrl !== '') {
        setUploadedImgUrls((prev) => {
          const m = new Map(prev)
          m.set(relPath!, previewUrl)
          const base = relPath!.replace(/^.*[\\/]/, '')
          if (base !== '') m.set(base, previewUrl)
          return m
        })
      }
      triggerToast('已替换图片')
    } catch (e: unknown) {
      triggerToast('替换图片失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setImgBusy(false)
    }
  }

  return h('div', {
    className: 'sw-covdesk' + (formatPainter.mode !== 'off' ? ' is-format-painting' : ''),
    ref: deskRef,
    onClick: () => setActiveId(null),
  },
    placeholderPortal,
    toastPortal,
    blockCtxPortal,
    ...pages.map((p, idx) => h(CoverInteractivePage, {
      key: idx,
      page: p,
      pageIndex: idx,
      totalPages: pages.length,
      deskW: deskSize.w,
      deskH: deskSize.h,
      fitMode,
      md: props.md,
      allBlocks: blocks,
      splitOriginRef,
      activeId,
      initialCaretRef,
      activeTextAreaRef,
      activeTextSelRef,
      activeLiveEditRef,
      activeLiveSelRef,
      activeTableCmdRef,
      isLiveMode,
      varResolver,
      onToast: triggerToast,
      onBlockContextMenu: handleBlockContextMenu,
      onSelect: setActiveId,
      onChange: props.onChange,
      onEditTable: props.onEditTable,
      imageUrls: mergedImageUrls,
      onReplaceImage: canUploadImage ? handleReplaceImage : undefined,
      imgBusy,
      dir: props.dir,
      tableHintMap,
      format: props.format,
      formCatalog: props.formCatalog,
      renderMode: props.renderMode,
      chapters: props.chapters,
      aiSlotValues: props.aiSlotValues,
      aiGeneratingKeys: props.aiGeneratingKeys,
      enableAiBlock: props.enableAiBlock,
      onRegenerateAiSlot: props.onRegenerateAiSlot,
      onUpdateAiSlotValue: props.onUpdateAiSlotValue,
      toolbarPortalTarget: props.toolbarPortalTarget,
    })),
  )
}

export const CoverVisualEditor = CoverInteractivePreview

/**
 * 将模板/封面 Markdown 实时转换为纯净只读 `CoverPreviewLineLite[]`（供 `[浏览 | 编辑]` 的浏览态渲染 `CoverPageCard` 使用）：
 * 同步保留未保存改动、图片 URL 映射、表单变量实值替换、AI 块已生成内容、表格合并与横/纵向分节。
 */
export function coverMdToPreviewLines(
  md: string,
  previewLines?: CoverPreviewLineLite[],
  formCatalog?: ProjectFormCatalogLite | null,
  aiSlotValues?: Record<string, string>,
  renderMode: 'values' | 'placeholder' = 'values',
): CoverPreviewLineLite[] {
  const isPlaceholder = renderMode === 'placeholder'
  const blocks = parseCoverBlocks(md)
  const hints = buildRenderHints(previewLines)
  const resolver = createCoverVarResolver(formCatalog)

  const out: CoverPreviewLineLite[] = []
  let tbli = 0

  for (const b of blocks) {
    if (b.kind === 'pagebreak') {
      out.push({
        kind: 'pagebreak',
        ...(b.orientation != null ? { orientation: b.orientation } : {}),
        ...(b.paperSize != null ? { paperSize: b.paperSize } : {}),
      })
    } else if (b.kind === 'orientation') {
      out.push({
        kind: 'orientation',
        orientation: b.orientation,
        ...(b.paperSize != null ? { paperSize: b.paperSize } : {}),
      })
    } else if (b.kind === 'margins') {
      out.push({ kind: 'section', margins: b.margins })
    } else if (b.kind === 'blank') {
      const cnt = Math.max(1, b.count)
      for (let i = 0; i < cnt; i += 1) {
        out.push({
          kind: 'blank',
          ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
          ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
          ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
        })
      }
    } else if (b.kind === 'image') {
      const base = b.path.replace(/^.*[\\/]/, '')
      const imageUrl = hints.imageUrls.get(b.path) ?? (base !== '' ? hints.imageUrls.get(base) : undefined)
      out.push({
        kind: 'image',
        role: b.role,
        image: b.path,
        ...(imageUrl != null ? { imageUrl } : {}),
        ...(b.width != null ? { width: b.width } : {}),
        ...(b.align != null ? { align: b.align } : {}),
        ...(b.rotate != null && b.rotate !== 0 ? { rotate: b.rotate } : {}),
      })
    } else if (b.kind === 'heading') {
      out.push({
        kind: 'heading',
        level: b.level,
        text: isPlaceholder ? b.text : resolver.resolveText(b.text),
        ...(b.font != null ? { font: b.font } : {}),
        ...(b.westFont != null ? { westFont: b.westFont } : {}),
        ...(b.size != null ? { size: b.size } : {}),
        ...(b.bold != null ? { bold: b.bold } : {}),
        ...(b.italic != null ? { italic: b.italic } : {}),
        ...(b.underline != null ? { underline: b.underline } : {}),
        ...(b.strike != null ? { strike: b.strike } : {}),
        ...(b.color != null ? { color: b.color } : {}),
        ...(b.align != null ? { align: b.align } : {}),
        ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
        ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
        ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
        ...(b.firstLineIndent != null ? { firstLineIndent: b.firstLineIndent } : {}),
      })
    } else if (b.kind === 'figureCaption' || b.kind === 'tableCaption') {
      out.push({
        kind: b.kind,
        text: isPlaceholder ? b.text : resolver.resolveText(b.text),
        ...(b.font != null ? { font: b.font } : {}),
        ...(b.westFont != null ? { westFont: b.westFont } : {}),
        ...(b.size != null ? { size: b.size } : {}),
        ...(b.bold != null ? { bold: b.bold } : {}),
        ...(b.italic != null ? { italic: b.italic } : {}),
        ...(b.underline != null ? { underline: b.underline } : {}),
        ...(b.strike != null ? { strike: b.strike } : {}),
        ...(b.color != null ? { color: b.color } : {}),
        ...(b.align != null ? { align: b.align } : {}),
        ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
        ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
        ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
        ...(b.firstLineIndent != null ? { firstLineIndent: b.firstLineIndent } : {}),
      })
    } else if (b.kind === 'formTable') {
      const hint = hints.tableRendered[tbli]
      tbli += 1
      if (!isPlaceholder && hint != null && hint.kind === 'table' && hint.cells != null) {
        out.push(hint)
      } else {
        out.push({
          kind: 'formTable',
          formTableKey: b.formTableKey,
          ...(b.borderless != null ? { borderless: b.borderless } : {}),
          ...(b.tableStyle != null ? { tableStyle: b.tableStyle } : {}),
        })
      }
    } else if (b.kind === 'table') {
      tbli += 1
      const rawRows = [b.headers, ...b.rows]
      const fallbackGrid = parseTableMerges(rawRows, { auto: false })
      const cells: CoverPreviewCellLite[][] = fallbackGrid.cells.map((row) => row.map((c) => ({
        text: isPlaceholder ? c.text : resolver.resolveText(c.text),
        ...(c.colspan != null && c.colspan > 1 ? { colspan: c.colspan } : {}),
        ...(c.vmerge != null ? { vmerge: c.vmerge } : {}),
        ...(c.merged ? { merged: true } : {}),
        ...(c.shading != null ? { shading: c.shading } : {}),
        ...(c.vAlign != null ? { vAlign: c.vAlign } : {}),
        ...(c.align != null ? { align: c.align } : {}),
        ...(c.font != null ? { font: c.font } : {}),
        ...(c.fontSize != null ? { fontSize: c.fontSize } : {}),
        ...(c.borders != null ? { borders: c.borders } : {}),
      })))
      out.push({
        kind: 'table',
        cells,
        rows: rawRows,
        borderless: b.borderless,
        ...(b.tableStyle != null ? { tableStyle: b.tableStyle } : {}),
        ...(b.fontSize != null ? { fontSize: b.fontSize } : {}),
        colAligns: [...b.aligns],
        ...(b.colWidths != null ? { colWidths: b.colWidths } : {}),
        ...(b.rowHeights != null ? { rowHeights: b.rowHeights } : {}),
      })
    } else if (b.kind === 'ai') {
      const val = (aiSlotValues?.[b.aiKey] ?? '').trim()
      if (val === '') {
        out.push({
          kind: 'text',
          text: '〔待 AI 生成：' + b.aiKey + '〕',
          ...(b.font != null ? { font: b.font } : {}),
          ...(b.westFont != null ? { westFont: b.westFont } : {}),
          ...(b.size != null ? { size: b.size } : {}),
          ...(b.bold != null ? { bold: b.bold } : {}),
          ...(b.italic != null ? { italic: b.italic } : {}),
          ...(b.underline != null ? { underline: b.underline } : {}),
          ...(b.strike != null ? { strike: b.strike } : {}),
          ...(b.color != null ? { color: b.color } : {}),
          ...(b.align != null ? { align: b.align } : {}),
          ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
          ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
          ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
          ...(b.firstLineIndent != null ? { firstLineIndent: b.firstLineIndent } : {}),
        })
      } else {
        for (const ln of val.split(/\r?\n/)) {
          if (ln.trim() === '') {
            out.push({
              kind: 'blank',
              ...(b.font != null ? { font: b.font } : {}),
              ...(b.westFont != null ? { westFont: b.westFont } : {}),
              ...(b.size != null ? { size: b.size } : {}),
              ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
              ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
              ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
            })
            continue
          }
          out.push({
            kind: 'text',
            text: ln,
            ...(b.font != null ? { font: b.font } : {}),
            ...(b.westFont != null ? { westFont: b.westFont } : {}),
            ...(b.size != null ? { size: b.size } : {}),
            ...(b.bold != null ? { bold: b.bold } : {}),
            ...(b.italic != null ? { italic: b.italic } : {}),
            ...(b.color != null ? { color: b.color } : {}),
            ...(b.align != null ? { align: b.align } : {}),
            ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
            ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
            ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
            ...(b.firstLineIndent != null ? { firstLineIndent: b.firstLineIndent } : {}),
          })
        }
      }
    } else if (b.kind === 'text') {
      out.push({
        kind: 'text',
        text: isPlaceholder ? b.text : resolver.resolveText(b.text),
        ...(b.font != null ? { font: b.font } : {}),
        ...(b.westFont != null ? { westFont: b.westFont } : {}),
        ...(b.size != null ? { size: b.size } : {}),
        ...(b.bold != null ? { bold: b.bold } : {}),
        ...(b.italic != null ? { italic: b.italic } : {}),
        ...(b.color != null ? { color: b.color } : {}),
        ...(b.align != null ? { align: b.align } : {}),
        ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
        ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
        ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
        ...(b.firstLineIndent != null ? { firstLineIndent: b.firstLineIndent } : {}),
      })
    }
  }
  return out
}
