/**
 * 工作台 0 Token 在线 Excel 表格编辑弹窗（Prompt 266）。
 *
 * 特点：
 *  - 通过 `GET /unit/xlsx` 加载多工作表网格、公式原文与合并单元格；
 *  - 顶部工作表标签切换 + 类 Excel 编辑栏（选中单元格坐标 + 值/公式输入框，支持 `=SUM(...)`）；
 *  - 表格区展示真实列字母（A/B/C…）与 1 起行号、正确渲染 `rowSpan`/`colSpan` 合并区；
 *  - 支持单击选中、双击原地编辑、在选中行上方/下方插入行与删除当前行；
 *  - 仅将有改动的单元格/行列操作汇总为 `operations` 提交到 `POST /unit/xlsx/edit`，全程 0 Token；
 *  - 严格使用现有 CSS 变量，完美兼容浅色与深色主题。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { hasDshmFilePreviewBridge, invokeDshmFilePreview, joinClientPath } from './dshm-file.js'
import { resolveCellDisplayColors } from './xlsx-cell-colors.js'

export { resolveCellDisplayColors } from './xlsx-cell-colors.js'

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

export function XlsxEditorModal(props: XlsxEditorModalProps): unknown {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [sheets, setSheets] = useState<ClientXlsxSheet[]>([])
  const [activeIdx, setActiveIdx] = useState(0)
  const [selected, setSelected] = useState<{ r: number; c: number }>({ r: 0, c: 0 })
  const [inlineEditing, setInlineEditing] = useState(false)
  const [formulaInput, setFormulaInput] = useState('')
  const [pendingOps, setPendingOps] = useState<PendingOp[]>([])
  const [dirtyCellKeys, setDirtyCellKeys] = useState<Set<string>>(() => new Set())
  const [openingLocal, setOpeningLocal] = useState(false)
  const [isDark, setIsDark] = useState<boolean>(() => readIsDarkTheme())
  const inlineInputRef = useRef<HTMLInputElement | null>(null)
  const effectiveNodeId = String(props.nodeId ?? '').trim()
  const effectiveFileRel = (String(props.fileRel ?? '').trim() || String(props.outputRel ?? '').trim()).replace(/\\/g, '/')

  const loadWorkbook = async (): Promise<boolean> => {
    setLoading(true)
    setError('')
    try {
      const queryPart = effectiveNodeId !== ''
        ? '&id=' + encodeURIComponent(effectiveNodeId)
        : '&fileRel=' + encodeURIComponent(effectiveFileRel)
      const j = await apiGet<{
        ok?: boolean
        sheets?: ClientXlsxSheet[]
        error?: string
      }>(API + '/unit/xlsx?project=' + encodeURIComponent(props.dir) + queryPart)
      if (j.ok !== true || !Array.isArray(j.sheets)) {
        setError(j.error || '加载 Excel 失败')
        setSheets([])
        return false
      } else {
        setSheets(j.sheets)
        setActiveIdx((prev) => (prev < j.sheets!.length ? prev : 0))
        setPendingOps([])
        setDirtyCellKeys(new Set())
        return true
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadWorkbook()
  }, [props.dir, effectiveNodeId, effectiveFileRel])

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
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape' && !inlineEditing) {
        if (typeof document !== 'undefined' && document.querySelector('.sw-im-mask:not(.is-pinned)') != null) {
          return
        }
        props.onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [inlineEditing, props.onClose])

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
    const cell = map.get(`${r}:${c}`)
    if (cell == null) {
      setFormulaInput('')
    } else if (cell.formula != null && cell.formula !== '') {
      setFormulaInput('=' + cell.formula)
    } else {
      setFormulaInput(cell.text)
    }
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
    if (activeSheet == null) return
    const ref = colLetters(c) + String(r + 1)
    const prev = cellMap.get(`${r}:${c}`)
    const prevExpr = prev == null ? '' : (prev.formula ? '=' + prev.formula : prev.text)
    if (prevExpr === rawVal) return

    const parsed = parseInputToOpValue(rawVal)
    const op: PendingOp = {
      op: 'set_cell',
      sheet: activeSheet.name,
      cell: ref,
      ...(parsed.formula != null ? { formula: parsed.formula } : { value: parsed.value ?? null }),
    }

    setPendingOps((prevOps) => {
      // 若末尾对同一工作表同一单元格重复修改且中间无插删行，直接合并最新值
      const next = [...prevOps]
      for (let i = next.length - 1; i >= 0; i -= 1) {
        const it = next[i]
        if (it.op === 'insert_rows' || it.op === 'delete_rows') break
        if (it.op === 'set_cell' && it.sheet === op.sheet && it.cell === op.cell) {
          next[i] = op
          return next
        }
      }
      next.push(op)
      return next
    })

    setDirtyCellKeys((prevSet) => {
      const next = new Set(prevSet)
      next.add(`${activeSheet.name}!${ref}`)
      return next
    })

    // 本地乐观更新预览
    setSheets((prevSheets) => prevSheets.map((sh, idx) => {
      if (idx !== activeIdx) return sh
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
    }))
  }

  const handleInsertRow = (atRow1: number): void => {
    if (activeSheet == null) return
    const atZero = atRow1 - 1
    setPendingOps((prev) => [...prev, { op: 'insert_rows', sheet: activeSheet.name, atRow: atRow1, count: 1 }])
    setSheets((prevSheets) => prevSheets.map((sh, idx) => {
      if (idx !== activeIdx) return sh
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
    }))
    setSelected({ r: atZero, c: selected.c })
  }

  const handleDeleteRow = (row1: number): void => {
    if (activeSheet == null) return
    const delZero = row1 - 1
    setPendingOps((prev) => [...prev, { op: 'delete_rows', sheet: activeSheet.name, startRow: row1, count: 1 }])
    setSheets((prevSheets) => prevSheets.map((sh, idx) => {
      if (idx !== activeIdx) return sh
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
    }))
    setSelected({ r: Math.max(0, delZero - 1), c: selected.c })
  }

  const handleSave = async (): Promise<void> => {
    if (pendingOps.length === 0 || saving) return
    setSaving(true)
    setError('')
    try {
      const j = await apiPost<{
        ok?: boolean
        sheets?: ClientXlsxSheet[]
        changedCells?: number
        recalculatedFormulas?: number
        version?: number | null
        error?: string
      }>(API + '/unit/xlsx/edit', {
        project: props.dir,
        ...(effectiveNodeId !== '' ? { id: effectiveNodeId } : { fileRel: effectiveFileRel }),
        operations: pendingOps,
        note: '工作台在线编辑 Excel',
      })
      if (j.ok !== true) {
        setError(j.error || '保存失败')
        return
      }
      if (Array.isArray(j.sheets)) {
        setSheets(j.sheets)
      }
      setPendingOps([])
      setDirtyCellKeys(new Set())
      const verTip = j.version != null ? `（已归档 v${j.version}）` : ''
      const recalcTip = (j.recalculatedFormulas ?? 0) > 0 ? `，重算 ${j.recalculatedFormulas} 个公式` : ''
      props.toast(`已保存 Excel${verTip}${recalcTip}`)
      props.onSaved()
    } catch (e) {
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

  const handleToggleHighlight = (): void => {
    if (activeSheet == null) return
    const { r, c } = selected
    const ref = colLetters(c) + String(r + 1)
    const prev = cellMap.get(`${r}:${c}`)
    const hasFill = prev?.fill != null && prev.fill !== ''
    const nextFill = hasFill ? 'none' : '#FFFF00'
    const op: PendingOp = {
      op: 'style_range',
      sheet: activeSheet.name,
      range: ref,
      fill: nextFill,
    }
    setPendingOps((prevOps) => {
      const next = [...prevOps]
      for (let i = next.length - 1; i >= 0; i -= 1) {
        const it = next[i]
        if (it.op === 'insert_rows' || it.op === 'delete_rows') break
        if (it.op === 'style_range' && it.sheet === op.sheet && it.range === op.range && it.fontColor === undefined && it.bold === undefined) {
          next[i] = op
          return next
        }
      }
      next.push(op)
      return next
    })
    setDirtyCellKeys((prevSet) => {
      const next = new Set(prevSet)
      next.add(`${activeSheet.name}!${ref}`)
      return next
    })
    setSheets((prevSheets) => prevSheets.map((sh, idx) => {
      if (idx !== activeIdx) return sh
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
    }))
  }

  const handleRefresh = async (): Promise<void> => {
    if (loading || saving) return
    if (pendingOps.length > 0) {
      const ok = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm('当前有未保存的表格修改，刷新将放弃未保存更改并重新加载最新文件，确定继续吗？')
        : true
      if (!ok) return
    }
    setInlineEditing(false)
    const loaded = await loadWorkbook()
    if (loaded) {
      props.toast('已刷新表格最新内容')
    }
  }

  const selRef = colLetters(selected.c) + String(selected.r + 1)
  const selCell = cellMap.get(`${selected.r}:${selected.c}`)
  const selHasFill = selCell?.fill != null && selCell.fill !== ''

  const overlayStyle = {
    position: 'fixed' as const,
    top: 0,
    left: 0,
    bottom: 0,
    right: 'var(--sw-im-dock-w, 0px)',
    zIndex: 45,
    background: 'rgba(15, 23, 42, 0.56)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '16px',
  }
  const dialogStyle = {
    width: 'min(1180px, 100%)',
    height: 'min(820px, 90vh)',
    background: 'var(--sw-card, var(--sw-bg, #ffffff))',
    color: 'var(--sw-ink, #1e293b)',
    border: '1px solid var(--sw-line, #cbd5e1)',
    borderRadius: '10px',
    boxShadow: '0 18px 48px rgba(0,0,0,0.28)',
    display: 'flex',
    flexDirection: 'column' as const,
    overflow: 'hidden',
  }
  const barStyle = {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '10px 14px',
    borderBottom: '1px solid var(--sw-line, #cbd5e1)',
    background: 'var(--sw-bg, transparent)',
    flexWrap: 'wrap' as const,
  }
  const cellBorder = '1px solid var(--sw-line, #cbd5e1)'

  return h('div', {
    className: 'sw-xlsx-modal-mask',
    style: overlayStyle,
    onClick: (ev: MouseEvent) => {
      if (ev.target === ev.currentTarget && !saving) props.onClose()
    },
  },
    h('div', { className: 'sw-xlsx-modal', style: dialogStyle, role: 'dialog', 'aria-modal': 'true' },
      // 1) 顶栏：标题 + 行操作 + 保存/关闭
      h('div', { style: barStyle },
        h('div', { style: { display: 'flex', flexDirection: 'column' as const, minWidth: 0, marginRight: 'auto' } },
          h('strong', { style: { fontSize: '14px', color: 'var(--sw-ink)' } }, '在线编辑表格 · ' + props.title),
          h('span', { style: { fontSize: '12px', color: 'var(--sw-mut)', fontFamily: 'var(--sw-font-mono)' } },
            props.outputRel + ' · 0 Token 本地原位编辑（保留原样式与公式）'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: loading || saving || activeSheet == null,
          title: '在当前选中行上方插入 1 行',
          onClick: () => handleInsertRow(selected.r + 1),
        }, '+ 上方插行'),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: loading || saving || activeSheet == null,
          title: '在当前选中行下方插入 1 行',
          onClick: () => handleInsertRow(selected.r + 2),
        }, '+ 下方插行'),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: loading || saving || activeSheet == null,
          title: '删除当前选中行（第 ' + String(selected.r + 1) + ' 行）',
          onClick: () => handleDeleteRow(selected.r + 1),
        }, '删当前行'),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: loading || saving || activeSheet == null,
          title: selHasFill ? `清除 ${selRef} 单元格底色` : `将 ${selRef} 单元格标为黄色`,
          onClick: handleToggleHighlight,
        }, selHasFill ? '清色' : '标黄'),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: loading || saving,
          title: '重新读取磁盘最新表格内容',
          onClick: () => { void handleRefresh() },
        }, '刷新'),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: openingLocal || effectiveFileRel === '',
          title: '用系统默认程序（Excel / WPS）打开此表格文件',
          onClick: () => { void handleOpenLocalFile() },
        }, openingLocal ? '打开中…' : '打开本地文件'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: loading || saving || pendingOps.length === 0,
          onClick: () => { void handleSave() },
        }, saving ? '保存中…' : (pendingOps.length > 0 ? `保存更改 (${pendingOps.length})` : '无修改')),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: saving,
          onClick: props.onClose,
        }, '关闭'),
      ),

      // 2) 工作表标签栏
      sheets.length > 0 ? h('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          padding: '6px 14px',
          borderBottom: '1px solid var(--sw-line, #cbd5e1)',
          background: 'var(--sw-bg, transparent)',
          overflowX: 'auto' as const,
        },
      },
        sheets.map((sh, idx) => h('button', {
          key: sh.name + ':' + String(idx),
          type: 'button',
          className: idx === activeIdx ? 'sw-btn pri' : 'sw-btn',
          style: { fontSize: '12px', padding: '4px 10px', whiteSpace: 'nowrap' as const },
          onClick: () => {
            setInlineEditing(false)
            setActiveIdx(idx)
            setSelected({ r: 0, c: 0 })
          },
        }, sh.name)),
      ) : null,

      // 3) 类 Excel 编辑栏（坐标 + 公式/值输入框）
      activeSheet != null ? h('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          padding: '8px 14px',
          borderBottom: '1px solid var(--sw-line, #cbd5e1)',
          background: 'var(--sw-card, var(--sw-bg))',
        },
      },
        h('span', {
          style: {
            minWidth: '58px',
            textAlign: 'center' as const,
            padding: '4px 8px',
            borderRadius: '4px',
            border: cellBorder,
            fontFamily: 'var(--sw-font-mono)',
            fontSize: '12px',
            fontWeight: 600,
            color: 'var(--sw-ink)',
            background: 'var(--sw-bg)',
          },
        }, selRef),
        h('span', { style: { fontSize: '12px', color: 'var(--sw-mut)', fontFamily: 'var(--sw-font-mono)' } }, 'fx'),
        h('input', {
          type: 'text',
          value: formulaInput,
          placeholder: '输入数字、文本或以 = 开头的公式（回车确认）',
          style: {
            flex: 1,
            height: '30px',
            padding: '0 10px',
            border: cellBorder,
            borderRadius: '5px',
            background: 'var(--sw-bg)',
            color: 'var(--sw-ink)',
            fontFamily: 'var(--sw-font-mono)',
            fontSize: '12.5px',
          },
          onInput: (ev: Event) => setFormulaInput((ev.target as HTMLInputElement).value),
          onChange: (ev: Event) => setFormulaInput((ev.target as HTMLInputElement).value),
          onKeyDown: (ev: KeyboardEvent) => {
            if (ev.key === 'Enter') {
              ev.preventDefault()
              commitCellEdit(selected.r, selected.c, formulaInput)
            }
          },
          onBlur: () => {
            commitCellEdit(selected.r, selected.c, formulaInput)
          },
        }),
      ) : null,

      error !== '' ? h('div', {
        style: {
          padding: '8px 14px',
          fontSize: '12px',
          color: '#ef4444',
          borderBottom: '1px solid var(--sw-line, #cbd5e1)',
        },
      }, '错误：' + error) : null,

      // 4) 主网格区
      h('div', { style: { flex: 1, overflow: 'auto' as const, position: 'relative' as const } },
        loading
          ? h('div', { style: { padding: '24px', color: 'var(--sw-mut)', fontSize: '13px' } }, '正在读取 Excel 工作簿…')
          : activeSheet == null
            ? h('div', { style: { padding: '24px', color: 'var(--sw-mut)', fontSize: '13px' } }, '未找到可编辑的工作表')
            : h('table', {
              style: {
                borderCollapse: 'collapse' as const,
                width: 'max-content',
                minWidth: '100%',
                fontSize: '12.5px',
                color: 'var(--sw-ink)',
              },
            },
              h('thead', null,
                h('tr', null,
                  h('th', {
                    style: {
                      position: 'sticky' as const,
                      top: 0,
                      left: 0,
                      zIndex: 3,
                      width: '44px',
                      minWidth: '44px',
                      padding: '5px 6px',
                      border: cellBorder,
                      background: 'var(--sw-bg)',
                      color: 'var(--sw-mut)',
                      textAlign: 'center' as const,
                      fontWeight: 600,
                    },
                  }, '#'),
                  Array.from({ length: colCount }, (_, c) => h('th', {
                    key: 'col-' + String(c),
                    style: {
                      position: 'sticky' as const,
                      top: 0,
                      zIndex: 2,
                      minWidth: '110px',
                      padding: '5px 8px',
                      border: cellBorder,
                      background: 'var(--sw-bg)',
                      color: 'var(--sw-mut)',
                      textAlign: 'center' as const,
                      fontFamily: 'var(--sw-font-mono)',
                      fontWeight: 600,
                    },
                  }, colLetters(c))),
                ),
              ),
              h('tbody', null,
                Array.from({ length: rowCount }, (_, r) => h('tr', { key: 'row-' + String(r) },
                  h('td', {
                    style: {
                      position: 'sticky' as const,
                      left: 0,
                      zIndex: 1,
                      padding: '4px 6px',
                      border: cellBorder,
                      background: selected.r === r ? 'var(--sw-pri-soft, rgba(59,130,246,0.14))' : 'var(--sw-bg)',
                      color: 'var(--sw-mut)',
                      textAlign: 'center' as const,
                      fontFamily: 'var(--sw-font-mono)',
                      fontSize: '11.5px',
                      userSelect: 'none' as const,
                    },
                    onClick: () => {
                      setInlineEditing(false)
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
                    const cellBg = displayColors.background != null
                      ? displayColors.background
                      : (isDirty
                        ? 'rgba(245, 158, 11, 0.14)'
                        : (hasFormula ? 'rgba(59, 130, 246, 0.06)' : 'var(--sw-card, var(--sw-bg))'))
                    return h('td', {
                      key: 'cell-' + key,
                      ...(span != null && span.rowSpan > 1 ? { rowSpan: span.rowSpan } : {}),
                      ...(span != null && span.colSpan > 1 ? { colSpan: span.colSpan } : {}),
                      title: hasFormula ? `公式：=${cell!.formula}` : ref,
                      style: {
                        position: 'relative' as const,
                        padding: isSel && inlineEditing ? '0' : '4px 8px',
                        border: cellBorder,
                        outline: isSel ? '2px solid var(--sw-pri, #2563eb)' : 'none',
                        outlineOffset: '-2px',
                        background: cellBg,
                        color: displayColors.color,
                        ...(cell?.bold === true ? { fontWeight: 600 } : {}),
                        maxWidth: '280px',
                        whiteSpace: 'pre-wrap' as const,
                        wordBreak: 'break-word' as const,
                        cursor: 'cell',
                        verticalAlign: 'middle' as const,
                      },
                      onClick: () => {
                        if (isSel) return
                        if (inlineEditing) {
                          commitCellEdit(selected.r, selected.c, formulaInput)
                          setInlineEditing(false)
                        }
                        setSelected({ r, c })
                      },
                      onDoubleClick: () => {
                        setSelected({ r, c })
                        setInlineEditing(true)
                      },
                    },
                      isDirty && displayColors.background != null
                        ? h('span', {
                          'aria-hidden': 'true',
                          style: {
                            position: 'absolute' as const,
                            top: 0,
                            left: 0,
                            width: 0,
                            height: 0,
                            borderTop: '7px solid #d97706',
                            borderRight: '7px solid transparent',
                            pointerEvents: 'none' as const,
                          },
                        })
                        : null,
                      isSel && inlineEditing
                        ? h('input', {
                          ref: inlineInputRef,
                          type: 'text',
                          value: formulaInput,
                          style: {
                            width: '100%',
                            height: '28px',
                            padding: '0 6px',
                            border: 'none',
                            outline: 'none',
                            background: 'var(--sw-bg)',
                            color: 'var(--sw-ink)',
                            fontFamily: 'var(--sw-font-mono)',
                            fontSize: '12.5px',
                            boxSizing: 'border-box' as const,
                          },
                          onInput: (ev: Event) => setFormulaInput((ev.target as HTMLInputElement).value),
                          onChange: (ev: Event) => setFormulaInput((ev.target as HTMLInputElement).value),
                          onKeyDown: (ev: KeyboardEvent) => {
                            if (ev.key === 'Enter') {
                              ev.preventDefault()
                              commitCellEdit(r, c, formulaInput)
                              setInlineEditing(false)
                              setSelected({ r: Math.min(rowCount - 1, r + 1), c })
                            } else if (ev.key === 'Escape') {
                              ev.preventDefault()
                              syncFormulaBar(r, c, cellMap)
                              setInlineEditing(false)
                            }
                          },
                          onBlur: () => {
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
    ),
  )
}
