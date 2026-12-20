/**
 * 工作台在线 Excel 表格编辑弹窗（标准 <Sheet> 外壳，1:1 对齐单节点编辑页面 UI 与 44px 安全区全屏）。
 *
 * 特点：
 *  - 通过 `GET /unit/xlsx` 加载多工作表网格、公式原文与合并单元格；
 *  - 顶栏支持 `[浏览 | 编辑]` 双态分段切换、刷新、本地打开、帮助说明与桌面全屏切换；
 *  - 编辑态提供次级工具带（上方/下方插行、删当前行、标黄/清除底色、撤销/重做）与 `fx` 公式栏；
 *  - 表格区展示真实列字母（A/B/C…）与 1 起行号、正确渲染 `rowSpan`/`colSpan` 合并区，底部提供紧凑工作表标签栏；
 *  - 支持 `Ctrl+S` 保存、`Ctrl+Z` 撤销、`Ctrl+Y / Ctrl+Shift+Z` 重做、`Esc` 分层退出及未保存/冲突守卫；
 *  - 严格复用标准 `.sw-*` 样式体系，完美兼容三套浅色配色、深色模式与鸿蒙移动端。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { hasDshmFilePreviewBridge, invokeDshmFilePreview, joinClientPath } from './dshm-file.js'
import { resolveCellDisplayColors } from './xlsx-cell-colors.js'
import { HScrollBar, InfoHelpButton, Sheet, UiIcon, useMobileNarrow } from './ui-shared-base.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import {
  XLSX_FULLSCREEN_KEY,
  XLSX_HISTORY_LIMIT,
  readXlsxFullscreenPref,
  writeXlsxFullscreenPref,
  resolveXlsxModalEscapeAction,
  createEmptyXlsxHistory,
  createXlsxSnapshot,
  pushXlsxHistory,
  undoXlsxHistory,
  redoXlsxHistory,
  type XlsxModalEscapeAction,
  type XlsxModalEscapeState,
  type XlsxEditSnapshot,
  type XlsxHistoryState,
} from './xlsx-modal-state.js'

export { resolveCellDisplayColors } from './xlsx-cell-colors.js'
export {
  XLSX_FULLSCREEN_KEY,
  XLSX_HISTORY_LIMIT,
  readXlsxFullscreenPref,
  writeXlsxFullscreenPref,
  resolveXlsxModalEscapeAction,
  createEmptyXlsxHistory,
  createXlsxSnapshot,
  pushXlsxHistory,
  undoXlsxHistory,
  redoXlsxHistory,
  type XlsxModalEscapeAction,
  type XlsxModalEscapeState,
  type XlsxEditSnapshot,
  type XlsxHistoryState,
} from './xlsx-modal-state.js'

export type XlsxEditorViewMode = 'view' | 'edit'

export interface ClientXlsxMerge {
  s: { r: number; c: number }
  e: { r: number; c: number }
  ref: string
}

export interface ClientXlsxCell {
  ref: string
  r: number
  c: number
  t: string
  raw: string | number | boolean | null
  text: string
  formula?: string
  fill?: string
  fontColor?: string
  bold?: boolean
}

export interface ClientXlsxSheet {
  name: string
  rowsCount: number
  colsCount: number
  merges: ClientXlsxMerge[]
  cells: ClientXlsxCell[]
}

export interface XlsxEditorModalProps {
  dir: string
  nodeId?: string
  fileRel?: string
  title: string
  sub?: string
  outputRel: string
  toast: (msg: string) => void
  onSaved: () => void
  onClose: () => void
}

type PendingOp =
  | { op: 'set_cell'; sheet: string; cell: string; value?: string | number | boolean | null; formula?: string; fill?: string; fontColor?: string; bold?: boolean }
  | { op: 'style_range'; sheet: string; range: string; fill?: string; fontColor?: string; bold?: boolean }
  | { op: 'insert_rows'; sheet: string; atRow: number; count: number }
  | { op: 'delete_rows'; sheet: string; startRow: number; count: number }

function readIsDarkTheme(): boolean {
  if (typeof document === 'undefined') return false
  if (document.documentElement?.getAttribute('data-sw-theme') === 'dark') return true
  return document.querySelector('[data-sw-theme="dark"]') != null
}

function colLetters(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function parseInputToOpValue(rawInput: string): { value?: string | number | boolean | null; formula?: string } {
  const s = rawInput
  const trimmed = s.trim()
  if (trimmed === '') return { value: null }
  if (trimmed.startsWith('=') && !trimmed.startsWith('==') && trimmed.length > 1) {
    return { formula: trimmed }
  }
  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return { value: num }
  }
  if (trimmed.toUpperCase() === 'TRUE') return { value: true }
  if (trimmed.toUpperCase() === 'FALSE') return { value: false }
  return { value: s }
}

function buildCellMap(sheet: ClientXlsxSheet): Map<string, ClientXlsxCell> {
  const m = new Map<string, ClientXlsxCell>()
  for (const c of sheet.cells) m.set(`${c.r}:${c.c}`, c)
  return m
}

function formatCellFormulaValue(cell: ClientXlsxCell | undefined): string {
  if (cell == null) return ''
  if (cell.formula != null && cell.formula !== '') return '=' + cell.formula
  return cell.text
}

export function XlsxEditorModal(props: XlsxEditorModalProps): unknown {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflictDetected, setConflictDetected] = useState(false)
  const [askCancel, setAskCancel] = useState(false)
  const [askRefresh, setAskRefresh] = useState(false)
  const [editView, setEditView] = useState<XlsxEditorViewMode>('edit')
  const [sheets, setSheets] = useState<ClientXlsxSheet[]>([])
  const [activeIdx, setActiveIdx] = useState(0)
  const [selected, setSelected] = useState<{ r: number; c: number }>({ r: 0, c: 0 })
  const [inlineEditing, setInlineEditing] = useState(false)
  const [formulaInput, setFormulaInput] = useState('')
  const [pendingOps, setPendingOps] = useState<PendingOp[]>([])
  const [dirtyCellKeys, setDirtyCellKeys] = useState<Set<string>>(() => new Set())
  const [history, setHistory] = useState<XlsxHistoryState<ClientXlsxSheet, PendingOp>>(() => createEmptyXlsxHistory())
  const [openingLocal, setOpeningLocal] = useState(false)
  const [isDark, setIsDark] = useState<boolean>(() => readIsDarkTheme())
  const isMobile = useMobileNarrow(768)
  const [fullscreen, setFullscreen] = useState<boolean>(() => readXlsxFullscreenPref())
  const isFullscreen = !isMobile && fullscreen
  const [vvRect, setVvRect] = useState<{ h: number; top: number; kbOpen: boolean } | null>(null)

  const inlineInputRef = useRef<HTMLInputElement | null>(null)
  const formulaInputRef = useRef<HTMLInputElement | null>(null)
  const cancelInlineBlurRef = useRef(false)
  const cancelFormulaBlurRef = useRef(false)
  const baseSha1Ref = useRef<string>('')
  const effectiveNodeId = String(props.nodeId ?? '').trim()
  const effectiveFileRel = (String(props.fileRel ?? '').trim() || String(props.outputRel ?? '').trim()).replace(/\\/g, '/')
  const resolvedNodeIdRef = useRef<string>(effectiveNodeId)

  const sheetsRef = useRef<ClientXlsxSheet[]>(sheets)
  const activeIdxRef = useRef<number>(activeIdx)
  const selectedRef = useRef<{ r: number; c: number }>(selected)
  const pendingOpsRef = useRef<PendingOp[]>(pendingOps)
  const dirtyCellKeysRef = useRef<Set<string>>(dirtyCellKeys)
  const historyRef = useRef<XlsxHistoryState<ClientXlsxSheet, PendingOp>>(history)
  const loadWorkbookRef = useRef<() => Promise<boolean>>(async () => false)

  resolvedNodeIdRef.current = effectiveNodeId !== '' ? effectiveNodeId : resolvedNodeIdRef.current
  sheetsRef.current = sheets
  activeIdxRef.current = activeIdx
  selectedRef.current = selected
  pendingOpsRef.current = pendingOps
  dirtyCellKeysRef.current = dirtyCellKeys
  historyRef.current = history

  const resetHistory = (): void => {
    const empty = createEmptyXlsxHistory<ClientXlsxSheet, PendingOp>()
    historyRef.current = empty
    setHistory(empty)
  }

  const pushHistoryBeforeMutation = (): void => {
    const before = createXlsxSnapshot(sheetsRef.current, pendingOpsRef.current, dirtyCellKeysRef.current)
    const nextHist = pushXlsxHistory(historyRef.current, before, XLSX_HISTORY_LIMIT)
    historyRef.current = nextHist
    setHistory(nextHist)
  }

  const loadWorkbook = async (): Promise<boolean> => {
    setLoading(true)
    setError('')
    setConflictDetected(false)
    setAskCancel(false)
    setAskRefresh(false)
    try {
      const queryPart = effectiveNodeId !== ''
        ? '&id=' + encodeURIComponent(effectiveNodeId)
        : '&fileRel=' + encodeURIComponent(effectiveFileRel)
      const j = await apiGet<{
        ok?: boolean
        id?: string
        sha1?: string
        sheets?: ClientXlsxSheet[]
        error?: string
      }>(API + '/unit/xlsx?project=' + encodeURIComponent(props.dir) + queryPart)
      if (j.ok !== true || !Array.isArray(j.sheets)) {
        setError(j.error || '加载 Excel 失败')
        sheetsRef.current = []
        setSheets([])
        return false
      }
      baseSha1Ref.current = typeof j.sha1 === 'string' ? j.sha1.trim().toLowerCase() : ''
      if (typeof j.id === 'string' && j.id.trim() !== '') {
        resolvedNodeIdRef.current = j.id.trim()
      }
      setConflictDetected(false)
      sheetsRef.current = j.sheets
      setSheets(j.sheets)
      const nextIdx = activeIdxRef.current < j.sheets.length ? activeIdxRef.current : 0
      activeIdxRef.current = nextIdx
      setActiveIdx(nextIdx)
      pendingOpsRef.current = []
      setPendingOps([])
      const emptyDirty = new Set<string>()
      dirtyCellKeysRef.current = emptyDirty
      setDirtyCellKeys(emptyDirty)
      resetHistory()
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setLoading(false)
    }
  }

  loadWorkbookRef.current = loadWorkbook

  useEffect(() => {
    resolvedNodeIdRef.current = effectiveNodeId
    void loadWorkbook()
  }, [props.dir, effectiveNodeId, effectiveFileRel])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const vv = window.visualViewport
    const sync = (): void => {
      if (vv == null) {
        setVvRect(null)
        return
      }
      const vh = Math.max(240, Math.round(vv.height))
      const top = Math.max(0, Math.round(vv.offsetTop))
      const kbOpen = vv.height < window.innerHeight - 80
      setVvRect((prev) => (prev != null && prev.h === vh && prev.top === top && prev.kbOpen === kbOpen ? prev : { h: vh, top, kbOpen }))
    }
    sync()
    vv?.addEventListener('resize', sync)
    vv?.addEventListener('scroll', sync)
    window.addEventListener('resize', sync)
    return () => {
      vv?.removeEventListener('resize', sync)
      vv?.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const normProject = (p: string): string => String(p ?? '').trim().replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
    const onImUnitUpdated = (rawEv: Event): void => {
      const detail = (rawEv as CustomEvent<{ project?: string; unitId?: string }>).detail
      if (detail == null) return
      const evProj = typeof detail.project === 'string' ? detail.project : ''
      const evUnitId = typeof detail.unitId === 'string' ? detail.unitId.trim() : ''
      const targetNodeId = effectiveNodeId !== '' ? effectiveNodeId : resolvedNodeIdRef.current
      if (evProj === '' || normProject(evProj) !== normProject(props.dir)) return
      if (targetNodeId === '' || evUnitId !== targetNodeId) return
      // 情况 A：弹窗内无未保存手改 → 静默刷新为最新表格与新 sha1；情况 B：已有未保存手改 → 保留草稿与旧 baseSha1
      if (pendingOpsRef.current.length === 0) {
        void loadWorkbookRef.current()
      }
    }
    window.addEventListener('solution:im-unit-updated', onImUnitUpdated)
    return () => window.removeEventListener('solution:im-unit-updated', onImUnitUpdated)
  }, [props.dir, effectiveNodeId])

  useEffect(() => {
    const syncTheme = (): void => setIsDark(readIsDarkTheme())
    syncTheme()
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
    const obs = new MutationObserver(syncTheme)
    if (document.documentElement != null) {
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sw-theme'] })
    }
    const rootEl = document.querySelector('.sw-root')
    if (rootEl != null) {
      obs.observe(rootEl, { attributes: true, attributeFilter: ['data-sw-theme'] })
    }
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    writeXlsxFullscreenPref(fullscreen)
  }, [fullscreen])

  const activeSheet = sheets[activeIdx] ?? null

  const cellMap = useMemo(() => {
    return activeSheet != null ? buildCellMap(activeSheet) : new Map<string, ClientXlsxCell>()
  }, [activeSheet])

  const mergeMeta = useMemo(() => {
    const spans = new Map<string, { rowSpan: number; colSpan: number }>()
    const covered = new Set<string>()
    if (activeSheet != null) {
      for (const m of activeSheet.merges) {
        const rs = Math.max(1, m.e.r - m.s.r + 1)
        const cs = Math.max(1, m.e.c - m.s.c + 1)
        spans.set(`${m.s.r}:${m.s.c}`, { rowSpan: rs, colSpan: cs })
        for (let r = m.s.r; r <= m.e.r; r += 1) {
          for (let c = m.s.c; c <= m.e.c; c += 1) {
            if (r === m.s.r && c === m.s.c) continue
            covered.add(`${r}:${c}`)
          }
        }
      }
    }
    return { spans, covered }
  }, [activeSheet])

  const rowCount = Math.max(12, (activeSheet?.rowsCount ?? 0) + 2)
  const colCount = Math.max(6, (activeSheet?.colsCount ?? 0) + 1)

  const syncFormulaBar = (r: number, c: number, map: Map<string, ClientXlsxCell>): void => {
    setFormulaInput(formatCellFormulaValue(map.get(`${r}:${c}`)))
  }

  useEffect(() => {
    syncFormulaBar(selected.r, selected.c, cellMap)
  }, [selected.r, selected.c, activeIdx, cellMap])

  useEffect(() => {
    if (inlineEditing) {
      window.setTimeout(() => inlineInputRef.current?.focus(), 0)
    }
  }, [inlineEditing])

  const commitCellEdit = (r: number, c: number, rawVal: string): void => {
    const curIdx = activeIdxRef.current
    const curSheet = sheetsRef.current[curIdx]
    if (curSheet == null) return
    const ref = colLetters(c) + String(r + 1)
    const prev = curSheet.cells.find((x) => x.r === r && x.c === c)
    const prevExpr = formatCellFormulaValue(prev)
    if (prevExpr === rawVal) return

    pushHistoryBeforeMutation()

    const parsed = parseInputToOpValue(rawVal)
    const op: PendingOp = {
      op: 'set_cell',
      sheet: curSheet.name,
      cell: ref,
      ...(parsed.formula != null ? { formula: parsed.formula } : { value: parsed.value ?? null }),
    }

    const nextOps = [...pendingOpsRef.current]
    let merged = false
    for (let i = nextOps.length - 1; i >= 0; i -= 1) {
      const it = nextOps[i]
      if (it.op === 'insert_rows' || it.op === 'delete_rows') break
      if (it.op === 'set_cell' && it.sheet === op.sheet && it.cell === op.cell) {
        nextOps[i] = op
        merged = true
        break
      }
    }
    if (!merged) nextOps.push(op)
    pendingOpsRef.current = nextOps
    setPendingOps(nextOps)

    const nextDirty = new Set(dirtyCellKeysRef.current)
    nextDirty.add(`${curSheet.name}!${ref}`)
    dirtyCellKeysRef.current = nextDirty
    setDirtyCellKeys(nextDirty)

    // 本地乐观更新预览
    const nextSheets = sheetsRef.current.map((sh, idx) => {
      if (idx !== curIdx) return sh
      const nextCells = sh.cells.filter((x) => !(x.r === r && x.c === c))
      const displayText = parsed.formula != null
        ? parsed.formula
        : (parsed.value == null ? '' : String(parsed.value))
      nextCells.push({
        ref,
        r,
        c,
        t: parsed.formula != null ? 'str' : (typeof parsed.value === 'number' ? 'n' : 'inlineStr'),
        raw: parsed.formula != null ? null : (parsed.value ?? null),
        text: displayText,
        ...(parsed.formula != null ? { formula: parsed.formula.replace(/^=/, '') } : {}),
        ...(prev?.fill != null ? { fill: prev.fill } : {}),
        ...(prev?.fontColor != null ? { fontColor: prev.fontColor } : {}),
        ...(prev?.bold === true ? { bold: true } : {}),
      })
      return {
        ...sh,
        rowsCount: Math.max(sh.rowsCount, r + 1),
        colsCount: Math.max(sh.colsCount, c + 1),
        cells: nextCells,
      }
    })
    sheetsRef.current = nextSheets
    setSheets(nextSheets)
  }

  const flushActiveInput = (): void => {
    if (inlineEditing && inlineInputRef.current != null) {
      const val = inlineInputRef.current.value
      cancelInlineBlurRef.current = true
      commitCellEdit(selectedRef.current.r, selectedRef.current.c, val)
      setInlineEditing(false)
      return
    }
    if (typeof document !== 'undefined' && formulaInputRef.current != null && document.activeElement === formulaInputRef.current) {
      commitCellEdit(selectedRef.current.r, selectedRef.current.c, formulaInputRef.current.value)
    }
  }

  const handleInsertRow = (atRow1: number): void => {
    const curIdx = activeIdxRef.current
    const curSheet = sheetsRef.current[curIdx]
    if (curSheet == null) return
    flushActiveInput()
    pushHistoryBeforeMutation()

    const atZero = atRow1 - 1
    const nextOps: PendingOp[] = [...pendingOpsRef.current, { op: 'insert_rows', sheet: curSheet.name, atRow: atRow1, count: 1 }]
    pendingOpsRef.current = nextOps
    setPendingOps(nextOps)

    const nextSheets = sheetsRef.current.map((sh, idx) => {
      if (idx !== curIdx) return sh
      const nextCells = sh.cells.map((cell) => {
        if (cell.r >= atZero) {
          const nr = cell.r + 1
          return { ...cell, r: nr, ref: colLetters(cell.c) + String(nr + 1) }
        }
        return cell
      })
      const nextMerges = sh.merges.map((m) => {
        if (m.s.r >= atZero) {
          const ns = { r: m.s.r + 1, c: m.s.c }
          const ne = { r: m.e.r + 1, c: m.e.c }
          return { s: ns, e: ne, ref: colLetters(ns.c) + String(ns.r + 1) + ':' + colLetters(ne.c) + String(ne.r + 1) }
        }
        if (m.e.r >= atZero) {
          const ne = { r: m.e.r + 1, c: m.e.c }
          return { s: m.s, e: ne, ref: colLetters(m.s.c) + String(m.s.r + 1) + ':' + colLetters(ne.c) + String(ne.r + 1) }
        }
        return m
      })
      return { ...sh, rowsCount: sh.rowsCount + 1, cells: nextCells, merges: nextMerges }
    })
    sheetsRef.current = nextSheets
    setSheets(nextSheets)
    setSelected({ r: atZero, c: selectedRef.current.c })
  }

  const handleDeleteRow = (row1: number): void => {
    const curIdx = activeIdxRef.current
    const curSheet = sheetsRef.current[curIdx]
    if (curSheet == null) return
    flushActiveInput()
    pushHistoryBeforeMutation()

    const delZero = row1 - 1
    const nextOps: PendingOp[] = [...pendingOpsRef.current, { op: 'delete_rows', sheet: curSheet.name, startRow: row1, count: 1 }]
    pendingOpsRef.current = nextOps
    setPendingOps(nextOps)

    const nextSheets = sheetsRef.current.map((sh, idx) => {
      if (idx !== curIdx) return sh
      const nextCells = sh.cells
        .filter((cell) => cell.r !== delZero)
        .map((cell) => {
          if (cell.r > delZero) {
            const nr = cell.r - 1
            return { ...cell, r: nr, ref: colLetters(cell.c) + String(nr + 1) }
          }
          return cell
        })
      const nextMerges: ClientXlsxMerge[] = []
      for (const m of sh.merges) {
        if (m.s.r === delZero && m.e.r === delZero) continue
        let sr = m.s.r
        let er = m.e.r
        if (sr > delZero) { sr -= 1; er -= 1 }
        else if (er >= delZero) { er -= 1 }
        if (er >= sr && (er > sr || m.e.c > m.s.c)) {
          nextMerges.push({
            s: { r: sr, c: m.s.c },
            e: { r: er, c: m.e.c },
            ref: colLetters(m.s.c) + String(sr + 1) + ':' + colLetters(m.e.c) + String(er + 1),
          })
        }
      }
      return { ...sh, rowsCount: Math.max(0, sh.rowsCount - 1), cells: nextCells, merges: nextMerges }
    })
    sheetsRef.current = nextSheets
    setSheets(nextSheets)
    setSelected({ r: Math.max(0, delZero - 1), c: selectedRef.current.c })
  }

  const handleToggleHighlight = (): void => {
    const curIdx = activeIdxRef.current
    const curSheet = sheetsRef.current[curIdx]
    if (curSheet == null) return
    flushActiveInput()
    pushHistoryBeforeMutation()

    const { r, c } = selectedRef.current
    const ref = colLetters(c) + String(r + 1)
    const prev = curSheet.cells.find((x) => x.r === r && x.c === c)
    const hasFill = prev?.fill != null && prev.fill !== ''
    const nextFill = hasFill ? 'none' : '#FFFF00'
    const op: PendingOp = {
      op: 'style_range',
      sheet: curSheet.name,
      range: ref,
      fill: nextFill,
    }
    const nextOps = [...pendingOpsRef.current]
    let merged = false
    for (let i = nextOps.length - 1; i >= 0; i -= 1) {
      const it = nextOps[i]
      if (it.op === 'insert_rows' || it.op === 'delete_rows') break
      if (it.op === 'style_range' && it.sheet === op.sheet && it.range === op.range && it.fontColor === undefined && it.bold === undefined) {
        nextOps[i] = op
        merged = true
        break
      }
    }
    if (!merged) nextOps.push(op)
    pendingOpsRef.current = nextOps
    setPendingOps(nextOps)

    const nextDirty = new Set(dirtyCellKeysRef.current)
    nextDirty.add(`${curSheet.name}!${ref}`)
    dirtyCellKeysRef.current = nextDirty
    setDirtyCellKeys(nextDirty)

    const nextSheets = sheetsRef.current.map((sh, idx) => {
      if (idx !== curIdx) return sh
      const existingIdx = sh.cells.findIndex((x) => x.r === r && x.c === c)
      const nextCells = [...sh.cells]
      if (existingIdx >= 0) {
        const cur = nextCells[existingIdx]
        if (nextFill === 'none') {
          const { fill: _drop, ...rest } = cur
          nextCells[existingIdx] = rest
        } else {
          nextCells[existingIdx] = { ...cur, fill: nextFill }
        }
      } else if (nextFill !== 'none') {
        nextCells.push({
          ref,
          r,
          c,
          t: 'empty',
          raw: null,
          text: '',
          fill: nextFill,
        })
      }
      return {
        ...sh,
        rowsCount: Math.max(sh.rowsCount, r + 1),
        colsCount: Math.max(sh.colsCount, c + 1),
        cells: nextCells,
      }
    })
    sheetsRef.current = nextSheets
    setSheets(nextSheets)
  }

  const applyRestoredSnapshot = (
    nextHist: XlsxHistoryState<ClientXlsxSheet, PendingOp>,
    snap: XlsxEditSnapshot<ClientXlsxSheet, PendingOp>,
  ): void => {
    if (inlineEditing) {
      cancelInlineBlurRef.current = true
      setInlineEditing(false)
    }
    historyRef.current = nextHist
    setHistory(nextHist)
    sheetsRef.current = snap.sheets
    setSheets(snap.sheets)
    pendingOpsRef.current = snap.pendingOps
    setPendingOps(snap.pendingOps)
    const nextDirty = new Set(snap.dirtyCellKeys)
    dirtyCellKeysRef.current = nextDirty
    setDirtyCellKeys(nextDirty)
    if (activeIdxRef.current >= snap.sheets.length) {
      const clamped = Math.max(0, snap.sheets.length - 1)
      activeIdxRef.current = clamped
      setActiveIdx(clamped)
    }
    if (snap.pendingOps.length === 0) {
      setAskCancel(false)
      setAskRefresh(false)
    }
  }

  const handleUndo = (): void => {
    if (loading || saving || historyRef.current.past.length === 0) return
    const current = createXlsxSnapshot(sheetsRef.current, pendingOpsRef.current, dirtyCellKeysRef.current)
    const res = undoXlsxHistory(historyRef.current, current, XLSX_HISTORY_LIMIT)
    if (res == null) return
    applyRestoredSnapshot(res.history, res.snapshot)
  }

  const handleRedo = (): void => {
    if (loading || saving || historyRef.current.future.length === 0) return
    const current = createXlsxSnapshot(sheetsRef.current, pendingOpsRef.current, dirtyCellKeysRef.current)
    const res = redoXlsxHistory(historyRef.current, current, XLSX_HISTORY_LIMIT)
    if (res == null) return
    applyRestoredSnapshot(res.history, res.snapshot)
  }

  const handleSave = async (forceOverwrite = false, closeAfterSave = false): Promise<void> => {
    flushActiveInput()
    const ops = pendingOpsRef.current
    if (ops.length === 0 || saving || loading) return
    setSaving(true)
    setError('')
    try {
      const j = await apiPost<{
        ok?: boolean
        sha1?: string
        code?: string
        currentSha1?: string
        sheets?: ClientXlsxSheet[]
        changedCells?: number
        recalculatedFormulas?: number
        version?: number | null
        error?: string
      }>(API + '/unit/xlsx/edit', {
        project: props.dir,
        ...(effectiveNodeId !== '' ? { id: effectiveNodeId } : { fileRel: effectiveFileRel }),
        operations: ops,
        note: '工作台在线编辑 Excel',
        ...(baseSha1Ref.current !== '' ? { expectedSha1: baseSha1Ref.current } : {}),
        ...(forceOverwrite ? { forceOverwrite: true } : {}),
      })
      if (j.ok !== true) {
        if (j.code === 'XLSX_CONFLICT') {
          setConflictDetected(true)
          setAskCancel(false)
          setAskRefresh(false)
          setError(j.error || '该表格刚刚已被工作台助手或其他窗口更新，为防止覆盖最新内容已暂停保存，请先加载最新表格或确认覆盖保存')
          return
        }
        setConflictDetected(false)
        setError(j.error || '保存失败')
        return
      }
      if (typeof j.sha1 === 'string' && j.sha1.trim() !== '') {
        baseSha1Ref.current = j.sha1.trim().toLowerCase()
      }
      setConflictDetected(false)
      setAskCancel(false)
      setAskRefresh(false)
      if (Array.isArray(j.sheets)) {
        sheetsRef.current = j.sheets
        setSheets(j.sheets)
      }
      pendingOpsRef.current = []
      setPendingOps([])
      const emptyDirty = new Set<string>()
      dirtyCellKeysRef.current = emptyDirty
      setDirtyCellKeys(emptyDirty)
      resetHistory()
      const verTip = j.version != null ? `（已归档 v${j.version}）` : ''
      const recalcTip = (j.recalculatedFormulas ?? 0) > 0 ? `，重算 ${j.recalculatedFormulas} 个公式` : ''
      props.toast(`已保存 Excel${verTip}${recalcTip}`)
      props.onSaved()
      if (closeAfterSave) {
        props.onClose()
      }
    } catch (e) {
      setConflictDetected(false)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const handleOpenLocalFile = async (): Promise<void> => {
    if (openingLocal || effectiveFileRel === '') return
    setOpeningLocal(true)
    try {
      const targetPath = joinClientPath(props.dir, effectiveFileRel)
      const j = await apiPost<{ ok?: boolean; via?: string; path?: string; error?: string }>(API + '/unit/open-file', {
        dialog: props.dir,
        path: targetPath,
        clientBridge: hasDshmFilePreviewBridge(),
      })
      if (j.ok !== true) {
        props.toast(String(j.error ?? '打开本地文件失败'))
        return
      }
      if (j.via === 'dshm-bridge') {
        const r = invokeDshmFilePreview(typeof j.path === 'string' && j.path !== '' ? j.path : targetPath)
        if (!r.ok) { props.toast(r.error); return }
        props.toast('正在打开系统预览')
      }
    } catch (e) {
      props.toast('打开失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setOpeningLocal(false)
    }
  }

  const handleRefresh = async (): Promise<void> => {
    if (loading || saving) return
    flushActiveInput()
    if (pendingOpsRef.current.length > 0) {
      setAskCancel(false)
      setAskRefresh(true)
      return
    }
    setInlineEditing(false)
    const loaded = await loadWorkbook()
    if (loaded) {
      props.toast('已刷新表格最新内容')
    }
  }

  const requestClose = (): void => {
    if (saving) return
    flushActiveInput()
    if (pendingOpsRef.current.length === 0) {
      props.onClose()
      return
    }
    setAskRefresh(false)
    setAskCancel(true)
  }

  const cancelInlineEdit = (): void => {
    cancelInlineBlurRef.current = true
    syncFormulaBar(selectedRef.current.r, selectedRef.current.c, cellMap)
    setInlineEditing(false)
  }

  const handleEscape = (): void => {
    if (inlineEditing) {
      cancelInlineEdit()
      return
    }
    if (typeof document !== 'undefined' && formulaInputRef.current != null && document.activeElement === formulaInputRef.current) {
      cancelFormulaBlurRef.current = true
      syncFormulaBar(selectedRef.current.r, selectedRef.current.c, cellMap)
      formulaInputRef.current.blur()
      return
    }
    const hasFloatingImOverlay = typeof document !== 'undefined' && document.querySelector('.sw-im-mask:not(.is-pinned)') != null
    const action = resolveXlsxModalEscapeAction({
      inlineEditing,
      hasFloatingImOverlay,
      askCancel,
      askRefresh,
      isFullscreen,
      saving,
    })
    if (action === 'exit-inline') {
      cancelInlineEdit()
    } else if (action === 'dismiss-guard') {
      setAskCancel(false)
      setAskRefresh(false)
    } else if (action === 'exit-fullscreen') {
      setFullscreen(false)
    } else if (action === 'close') {
      requestClose()
    }
  }

  const switchEditView = (next: XlsxEditorViewMode): void => {
    if (next === editView) return
    if (next === 'view') {
      flushActiveInput()
      setInlineEditing(false)
    }
    setEditView(next)
  }

  // 全局快捷键：Ctrl+S / Cmd+S 保存、Ctrl+Z 撤销、Ctrl+Y / Ctrl+Shift+Z 重做
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      const evtTarget = e.target as HTMLElement | null
      if (evtTarget != null && typeof evtTarget.closest === 'function' && evtTarget.closest('.sw-im-modal,.sw-im-portal,.sw-im-libpop,.sw-im-imgbox') != null) return
      if (!isModKey(e)) return
      const k = shortcutKeyOf(e)
      if (!e.shiftKey && k === 's') {
        e.preventDefault()
        e.stopPropagation()
        flushActiveInput()
        if (pendingOpsRef.current.length === 0) {
          if (!loading && !saving) props.toast('当前没有未保存的修改')
          return
        }
        void handleSave(false)
        return
      }
      if (editView !== 'edit') return
      const tag = (evtTarget?.tagName ?? '').toUpperCase()
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (!e.shiftKey && k === 'z') {
        if (historyRef.current.past.length > 0) {
          e.preventDefault()
          e.stopPropagation()
          handleUndo()
        }
        return
      }
      if (((k === 'y' && !e.shiftKey) || (e.shiftKey && k === 'z')) && historyRef.current.future.length > 0) {
        e.preventDefault()
        e.stopPropagation()
        handleRedo()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [editView, loading, saving, inlineEditing, activeIdx, selected.r, selected.c])

  const selRef = colLetters(selected.c) + String(selected.r + 1)
  const selCell = cellMap.get(`${selected.r}:${selected.c}`)
  const selHasFill = selCell?.fill != null && selCell.fill !== ''

  const resolvedSub = (props.sub ?? '').trim() !== '' ? props.sub!.trim() : props.title
  const mobileTitle = (() => {
    const firstPart = resolvedSub.split('·')[0]?.trim() ?? ''
    return firstPart !== '' ? firstPart : props.title
  })()
  const mobileVerPart = (() => {
    const parts = resolvedSub.split('·').map((s) => s.trim()).filter((s) => s !== '')
    return parts.length > 1 ? parts.slice(1).join(' · ') : ''
  })()

  const footerStats = loading
    ? '正在读取工作簿…'
    : activeSheet == null
      ? '共 0 个工作表'
      : '共 ' + String(sheets.length) + ' 个工作表 · 当前 ' + String(activeSheet.rowsCount) + ' 行 × ' + String(activeSheet.colsCount) + ' 列'
        + (pendingOps.length > 0 ? ' · 已修改 ' + String(pendingOps.length) + ' 处' : '')

  const mobileSubMeta = (() => {
    const parts: string[] = []
    if (mobileVerPart !== '') parts.push(mobileVerPart)
    if (!loading && activeSheet != null) {
      parts.push(String(activeSheet.rowsCount) + '×' + String(activeSheet.colsCount))
    }
    if (pendingOps.length > 0) parts.push('已改 ' + String(pendingOps.length) + ' 处')
    return parts.join(' · ')
  })()

  const saveBtnLabel = effectiveNodeId !== '' ? '保存为新版本' : '保存'

  const helpItems = useMemo(() => {
    const items: Array<string | { label: string; value: string }> = []
    if (effectiveFileRel !== '') {
      items.push({ label: '文件路径', value: effectiveFileRel })
    }
    if (sheets.length > 0) {
      items.push({ label: '工作表数', value: String(sheets.length) + ' 个' })
    }
    items.push('双击单元格或通过 fx 公式栏修改并回车提交，支持 =SUM(...) 等公式自动重算并保留原表样式与合并单元格。')
    items.push('快捷键：Ctrl+S 保存 · Ctrl+Z 撤销 · Ctrl+Y / Ctrl+Shift+Z 重做 · Esc 取消输入或退出全屏。')
    return items
  }, [effectiveFileRel, sheets.length])

  const helpBtnEl = h(InfoHelpButton, {
    title: '表格编辑与保存说明',
    items: helpItems,
  })

  const viewModeSegEl = h('div', { className: 'sw-edseg', role: 'group', 'aria-label': '视图模式' },
    h('button', {
      type: 'button',
      className: 'sw-edseg-b' + (editView === 'view' ? ' on' : ''),
      title: '切换为纯净阅览模式（隐藏编辑工具栏与公式栏）',
      onClick: () => switchEditView('view'),
    }, '浏览'),
    h('button', {
      type: 'button',
      className: 'sw-edseg-b' + (editView === 'edit' ? ' on' : ''),
      title: '编辑模式（支持双击单元格、公式栏与行列操作）',
      onClick: () => switchEditView('edit'),
    }, '编辑'),
  )

  const refreshBtnEl = h('button', {
    type: 'button',
    className: 'sw-mini',
    disabled: loading || saving,
    title: '重新读取最新表格内容',
    onClick: () => { void handleRefresh() },
  }, '刷新')

  const openLocalBtnEl = effectiveFileRel !== ''
    ? h('button', {
      type: 'button',
      className: 'sw-mini',
      disabled: openingLocal,
      title: '用系统默认程序（Excel / WPS）打开此表格文件',
      onClick: () => { void handleOpenLocalFile() },
    }, openingLocal ? '打开中…' : '本地打开')
    : null

  const headControls = isMobile
    ? h(HScrollBar, {
      className: 'sw-edhead-acts-hs',
      innerClassName: 'sw-edhead-acts is-mobile',
      size: 'sub',
      fadeBg: isDark ? '#1b1b1e' : '#ffffff',
    },
      viewModeSegEl,
      refreshBtnEl,
      openLocalBtnEl,
      h('button', {
        type: 'button',
        className: 'sw-btn pri sw-artedit-mob-save',
        disabled: saving || loading || pendingOps.length === 0,
        onClick: () => { void handleSave(false) },
      }, h(UiIcon, { name: 'save' }), saving ? '保存中…' : '保存'),
      helpBtnEl,
    )
    : h('div', { className: 'sw-edhead-acts' },
      viewModeSegEl,
      refreshBtnEl,
      openLocalBtnEl,
      helpBtnEl,
      h('button', {
        type: 'button',
        className: 'sw-imp-fsbtn' + (isFullscreen ? ' on' : ''),
        title: isFullscreen ? '退出全屏 (Esc)' : '全屏编辑',
        'aria-label': isFullscreen ? '退出全屏 (Esc)' : '全屏编辑',
        'aria-pressed': isFullscreen,
        onClick: () => setFullscreen((v) => !v),
      },
        isFullscreen
          ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
            h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }),
          )
          : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
            h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' }),
          ),
      ),
    )

  const vvKbOpen = vvRect?.kbOpen === true
  const vvWrapStyle: Record<string, string> | undefined = (isMobile || vvKbOpen) && vvRect != null
    ? { '--sw-vv-h': String(vvRect.h) + 'px', '--sw-vv-top': String(vvRect.top) + 'px' }
    : undefined

  const modalBody = h('div', { className: 'sw-art-editmodal sw-xlsx-body' },
    // 移动端非冲突保存错误条
    isMobile && error !== '' && !conflictDetected
      ? h('div', { className: 'sw-artedit-moberr', role: 'alert' }, error)
      : null,

    // 冲突守卫提示条（409 XLSX_CONFLICT）
    conflictDetected && error !== ''
      ? h('div', { className: 'sw-closeguard', role: 'alert' },
        h('span', null, '该表格内容已在外部更新：' + error),
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: loading || saving,
          onClick: () => {
            setInlineEditing(false)
            void loadWorkbook()
          },
        }, loading ? '加载中…' : '重新加载最新内容'),
        h('button', {
          type: 'button',
          className: 'sw-btn danger',
          disabled: loading || saving,
          onClick: () => { void handleSave(true) },
        }, saving ? '保存中…' : '仍以当前编辑覆盖保存'),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: loading || saving,
          onClick: () => {
            setConflictDetected(false)
            setError('')
          },
        }, '关闭提示'),
      )
      : null,

    // 未保存关闭守卫提示条
    askCancel
      ? h('div', { className: 'sw-closeguard', role: 'alert' },
        h('span', null, '表格内容有改动未保存，关闭会丢掉。'),
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: saving,
          onClick: () => { void handleSave(false, true) },
        }, saving ? '保存中…' : '保存'),
        h('button', {
          type: 'button',
          className: 'sw-btn danger',
          disabled: saving,
          onClick: props.onClose,
        }, '放弃'),
      )
      : null,

    // 未保存刷新确认提示条
    askRefresh
      ? h('div', { className: 'sw-closeguard', role: 'alert' },
        h('span', null, '表格内容有改动未保存，刷新将丢弃当前修改并重新加载最新文件。'),
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-btn danger',
          disabled: loading || saving,
          onClick: () => {
            setAskRefresh(false)
            setInlineEditing(false)
            void loadWorkbook().then((loaded) => {
              if (loaded) props.toast('已刷新表格最新内容')
            })
          },
        }, loading ? '加载中…' : '放弃修改并刷新'),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: loading || saving,
          onClick: () => setAskRefresh(false),
        }, '取消'),
      )
      : null,

    // 第二层 A：次级编辑工具带（仅编辑态显示）
    editView === 'edit'
      ? h('div', { className: 'sw-edbar sw-xlsx-toolbar', role: 'toolbar', 'aria-label': '表格编辑工具栏' },
        h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: loading || saving || activeSheet == null,
          title: '在当前选中行上方插入 1 行',
          onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
          onClick: () => handleInsertRow(selected.r + 1),
        }, '+ 上方插行'),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: loading || saving || activeSheet == null,
          title: '在当前选中行下方插入 1 行',
          onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
          onClick: () => handleInsertRow(selected.r + 2),
        }, '+ 下方插行'),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: loading || saving || activeSheet == null,
          title: '删除当前选中行（第 ' + String(selected.r + 1) + ' 行）',
          onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
          onClick: () => handleDeleteRow(selected.r + 1),
        }, '删当前行'),
        h('span', { className: 'sw-edbar-sep', 'aria-hidden': 'true' }),
        h('button', {
          type: 'button',
          className: 'sw-mini' + (selHasFill ? ' on' : ''),
          disabled: loading || saving || activeSheet == null,
          title: selHasFill ? `清除 ${selRef} 单元格底色` : `将 ${selRef} 单元格标为黄色`,
          onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
          onClick: handleToggleHighlight,
        }, selHasFill ? '清除底色' : '标黄'),
        h('div', { className: 'sw-xlsx-toolbar-r' },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: loading || saving || history.past.length === 0,
            title: '撤销上一步编辑（Ctrl+Z）',
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: handleUndo,
          }, '↶ 撤销'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: loading || saving || history.future.length === 0,
            title: '重做（Ctrl+Y / Ctrl+Shift+Z）',
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: handleRedo,
          }, '↷ 重做'),
        ),
      )
      : null,

    // 第二层 B：公式编辑栏（仅编辑态显示）
    editView === 'edit' && activeSheet != null
      ? h('div', { className: 'sw-xlsx-fxbar' },
        h('span', { className: 'sw-xlsx-fxcoord', title: '当前选中单元格坐标' }, selRef),
        h('span', { className: 'sw-xlsx-fxtag', 'aria-hidden': 'true' }, 'fx'),
        h('input', {
          ref: formulaInputRef,
          type: 'text',
          className: 'sw-xlsx-fxinput',
          value: formulaInput,
          placeholder: '输入数字、文本或以 = 开头的公式（回车确认，Esc 取消）',
          'aria-label': '公式与单元格内容输入框',
          onInput: (ev: { target: { value: string } }) => setFormulaInput(ev.target.value),
          onChange: (ev: { target: { value: string } }) => setFormulaInput(ev.target.value),
          onKeyDown: (ev: { key: string; preventDefault(): void }) => {
            if (ev.key === 'Enter') {
              ev.preventDefault()
              commitCellEdit(selected.r, selected.c, formulaInput)
            } else if (ev.key === 'Escape') {
              ev.preventDefault()
              cancelFormulaBlurRef.current = true
              syncFormulaBar(selected.r, selected.c, cellMap)
              formulaInputRef.current?.blur()
            }
          },
          onBlur: () => {
            if (cancelFormulaBlurRef.current) {
              cancelFormulaBlurRef.current = false
              return
            }
            commitCellEdit(selected.r, selected.c, formulaInput)
          },
        }),
      )
      : null,

    // 第三层：主表格画布 + 底部紧凑工作表（Sheet）标签栏
    h('div', { className: 'sw-xlsx-stage' },
      h('div', { className: 'sw-xlsx-gridwrap' },
        loading
          ? h('div', { className: 'sw-xlsx-empty' }, '正在读取 Excel 工作簿…')
          : activeSheet == null
            ? h('div', { className: 'sw-xlsx-empty' }, error !== '' ? error : '未找到可编辑的工作表')
            : h('table', {
              className: 'sw-xlsx-table' + (editView === 'view' ? ' is-readonly' : ''),
            },
              h('thead', null,
                h('tr', null,
                  h('th', { className: 'sw-xlsx-corner' }, '#'),
                  Array.from({ length: colCount }, (_, c) => h('th', {
                    key: 'col-' + String(c),
                    className: 'sw-xlsx-colhd' + (selected.c === c ? ' is-sel' : ''),
                  }, colLetters(c))),
                ),
              ),
              h('tbody', null,
                Array.from({ length: rowCount }, (_, r) => h('tr', { key: 'row-' + String(r) },
                  h('td', {
                    className: 'sw-xlsx-rowhd' + (selected.r === r ? ' is-sel' : ''),
                    onClick: () => {
                      if (inlineEditing) {
                        commitCellEdit(selected.r, selected.c, formulaInput)
                        setInlineEditing(false)
                      }
                      setSelected({ r, c: 0 })
                    },
                  }, String(r + 1)),
                  Array.from({ length: colCount }, (_, c) => {
                    const key = `${r}:${c}`
                    if (mergeMeta.covered.has(key)) return null
                    const span = mergeMeta.spans.get(key)
                    const cell = cellMap.get(key)
                    const isSel = selected.r === r && selected.c === c
                    const ref = colLetters(c) + String(r + 1)
                    const isDirty = dirtyCellKeys.has(`${activeSheet.name}!${ref}`)
                    const hasFormula = cell?.formula != null && cell.formula !== ''
                    const displayColors = resolveCellDisplayColors(cell?.fill, cell?.fontColor, isDark)
                    const cellInlineStyle: Record<string, string> | undefined =
                      displayColors.background != null || displayColors.color != null
                        ? {
                          ...(displayColors.background != null ? { background: displayColors.background } : {}),
                          ...(displayColors.color != null ? { color: displayColors.color } : {}),
                        }
                        : undefined
                    const cellCls = 'sw-xlsx-cell'
                      + (isSel ? ' is-sel' : '')
                      + (isSel && inlineEditing && editView === 'edit' ? ' is-editing' : '')
                      + (isDirty ? ' is-dirty' : '')
                      + (hasFormula ? ' is-formula' : '')
                      + (cell?.bold === true ? ' is-bold' : '')
                      + (displayColors.background != null ? ' has-fill' : '')
                    return h('td', {
                      key: 'cell-' + key,
                      className: cellCls,
                      ...(span != null && span.rowSpan > 1 ? { rowSpan: span.rowSpan } : {}),
                      ...(span != null && span.colSpan > 1 ? { colSpan: span.colSpan } : {}),
                      title: hasFormula ? `公式：=${cell!.formula}` : ref,
                      ...(cellInlineStyle != null ? { style: cellInlineStyle } : {}),
                      onClick: () => {
                        if (isSel) return
                        if (inlineEditing) {
                          commitCellEdit(selected.r, selected.c, formulaInput)
                          setInlineEditing(false)
                        }
                        setSelected({ r, c })
                      },
                      onDoubleClick: () => {
                        if (editView !== 'edit') return
                        setSelected({ r, c })
                        setInlineEditing(true)
                      },
                    },
                      isDirty && displayColors.background != null
                        ? h('span', { className: 'sw-xlsx-dirty-mark', 'aria-hidden': 'true' })
                        : null,
                      isSel && inlineEditing && editView === 'edit'
                        ? h('input', {
                          ref: inlineInputRef,
                          type: 'text',
                          className: 'sw-xlsx-inline-in',
                          value: formulaInput,
                          onInput: (ev: { target: { value: string } }) => setFormulaInput(ev.target.value),
                          onChange: (ev: { target: { value: string } }) => setFormulaInput(ev.target.value),
                          onKeyDown: (ev: { key: string; preventDefault(): void }) => {
                            if (ev.key === 'Enter') {
                              ev.preventDefault()
                              cancelInlineBlurRef.current = true
                              commitCellEdit(r, c, formulaInput)
                              setInlineEditing(false)
                              setSelected({ r: Math.min(rowCount - 1, r + 1), c })
                            } else if (ev.key === 'Escape') {
                              ev.preventDefault()
                              cancelInlineEdit()
                            }
                          },
                          onBlur: () => {
                            if (cancelInlineBlurRef.current) {
                              cancelInlineBlurRef.current = false
                              return
                            }
                            commitCellEdit(r, c, formulaInput)
                            setInlineEditing(false)
                          },
                        })
                        : (cell?.text ?? ''),
                    )
                  }),
                )),
              ),
            ),
      ),

      // 底部紧凑工作表切换标签栏
      sheets.length > 0
        ? h('div', { className: 'sw-xlsx-tabs', role: 'tablist', 'aria-label': '工作表切换' },
          sheets.map((sh, idx) => h('button', {
            key: sh.name + ':' + String(idx),
            type: 'button',
            role: 'tab',
            'aria-selected': idx === activeIdx,
            className: 'sw-xlsx-tab' + (idx === activeIdx ? ' on' : ''),
            onClick: () => {
              if (inlineEditing) {
                commitCellEdit(selected.r, selected.c, formulaInput)
                setInlineEditing(false)
              }
              activeIdxRef.current = idx
              setActiveIdx(idx)
              setSelected({ r: 0, c: 0 })
            },
          }, sh.name)),
        )
        : null,
    ),
  )

  return h(Sheet, {
    key: 'xlsx-edit',
    title: isMobile ? mobileTitle : '编辑表格',
    sub: isMobile ? undefined : resolvedSub,
    subMeta: isMobile && mobileSubMeta !== '' ? h('span', null, mobileSubMeta) : undefined,
    wide: true,
    className: 'sw-sheet-artedit sw-xlsx-sheet' + (isFullscreen ? ' is-fullscreen' : ''),
    wrapClassName: 'sw-artedit-fullwrap'
      + (vvKbOpen ? ' is-vv-kb' : '')
      + (isFullscreen ? ' is-fullscreen' : ''),
    wrapStyle: vvWrapStyle,
    onClose: requestClose,
    onEscape: handleEscape,
    headAction: headControls,
    footer: isMobile
      ? undefined
      : h('div', { className: 'sw-sheet-f' },
        h('span', { className: 'sw-hint' }, footerStats),
        h('span', { className: 'sw-grow' }),
        error !== '' && !conflictDetected ? h('span', { className: 'sw-warn' }, error) : null,
        h('button', { type: 'button', className: 'sw-btn', disabled: saving, onClick: requestClose }, '取消'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: saving || loading || pendingOps.length === 0,
          onClick: () => { void handleSave(false) },
        }, h(UiIcon, { name: 'save' }), saving ? '保存中…' : saveBtnLabel),
      ),
  }, modalBody)
}
