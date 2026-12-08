/**
 * 「合稿 → 表格合集（Excel）」独立面板：
 *  - 通过 `GET /table/list` 扫描项目全部参与合稿章节的表格元数据；
 *  - 支持按章节/表题/列名检索、快捷勾选（全选 / 全不选 / 仅选含公式 / 仅选报价/概算）、上下调序与自定义 Sheet 名；
 *  - 支持 3 种组合模式（每表独立 Sheet / 按名称分组合并 / 合并为 1 个 Sheet），按名称分组模式提供已有分组名 datalist 联想；
 *  - 导出时通过 `POST /table/export-xlsx` 生成真公式 `.xlsx`，可选同步落盘至 `<项目>/成果/` 并联动刷新成品列表。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet } from './http.js'
import { InfoHelpButton } from './ui-shared.js'

export type XlsxCombineMode = 'per-sheet' | 'by-group' | 'single-sheet'

export interface ProjectTableMeta {
  tableId: string
  unitId: string
  chapterTitle: string
  caption: string
  defaultSheetName: string
  rows: number
  cols: number
  formulaCount: number
  previewHeaders: string[]
  isNumericOrQuote: boolean
}

export interface AssembleXlsxTabProps {
  dir: string
  previewDrafts?: Record<string, string>
  busy?: boolean
  toast: (s: string) => void
  onSavedToOutput?: (info: { rel: string; name: string }) => void
  onOpenOutputRel?: (rel: string) => void
}

function triggerXlsxBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName.toLowerCase().endsWith('.xlsx') ? fileName : fileName + '.xlsx'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  window.setTimeout(() => {
    try { document.body.removeChild(a) } catch { /* ignore */ }
    URL.revokeObjectURL(url)
  }, 300)
}

function normalizeXlsxFileInput(raw: string, fallbackBase: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return fallbackBase + '_表格合集.xlsx'
  return trimmed.toLowerCase().endsWith('.xlsx') ? trimmed : trimmed + '.xlsx'
}

export function AssembleXlsxTab(props: AssembleXlsxTabProps): unknown {
  const groupDatalistId = useRef('sw-ax-grp-' + Math.random().toString(36).slice(2, 9)).current
  const [loading, setLoading] = useState(true)
  const [loadErr, setLoadErr] = useState('')
  const [projectName, setProjectName] = useState('')
  const [tables, setTables] = useState<ProjectTableMeta[]>([])
  const [orderIds, setOrderIds] = useState<string[]>([])
  const [selectedSet, setSelectedSet] = useState<Set<string>>(() => new Set())
  const [sheetNames, setSheetNames] = useState<Record<string, string>>({})
  const [query, setQuery] = useState('')
  const [combineMode, setCombineMode] = useState<XlsxCombineMode>('per-sheet')
  const [singleSheetName, setSingleSheetName] = useState('表格合集')
  const [fileName, setFileName] = useState('')
  const [fileNameDirty, setFileNameDirty] = useState(false)
  const [saveToOutput, setSaveToOutput] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [exportErr, setExportErr] = useState('')
  const [lastSaved, setLastSaved] = useState<{ rel: string; name: string } | null>(null)

  const dirBase = useMemo(() => {
    const seg = props.dir.replace(/[\\/]+$/, '').replace(/^.*[\\/]/, '').trim()
    return seg !== '' ? seg : '项目'
  }, [props.dir])

  const loadTableList = async (): Promise<void> => {
    setLoading(true)
    setLoadErr('')
    try {
      const j = await apiGet<{
        ok?: boolean
        projectName?: string
        tables?: ProjectTableMeta[]
        error?: string
      }>(API + '/table/list?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) {
        setLoadErr(String(j.error ?? '读取项目表格清单失败'))
        return
      }
      const list = Array.isArray(j.tables) ? j.tables : []
      const pName = typeof j.projectName === 'string' && j.projectName.trim() !== '' ? j.projectName.trim() : dirBase
      setProjectName(pName)
      setTables(list)
      const ids = list.map((t) => t.tableId)
      setOrderIds(ids)
      setSelectedSet(new Set(ids))
      const nextNames: Record<string, string> = {}
      for (const t of list) nextNames[t.tableId] = t.defaultSheetName || t.caption
      setSheetNames(nextNames)
      if (!fileNameDirty) {
        setFileName(pName + '_表格合集.xlsx')
      }
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setFileNameDirty(false)
    setLastSaved(null)
    setExportErr('')
    void loadTableList()
  }, [props.dir])

  const byId = useMemo(() => new Map(tables.map((t) => [t.tableId, t])), [tables])

  const orderedTables = useMemo(() => {
    const out: ProjectTableMeta[] = []
    for (const id of orderIds) {
      const hit = byId.get(id)
      if (hit != null) out.push(hit)
    }
    return out
  }, [orderIds, byId])

  const normalizedQuery = query.trim().toLowerCase()
  const visibleTables = useMemo(() => {
    if (normalizedQuery === '') return orderedTables
    return orderedTables.filter((t) => {
      const hay = (t.caption + ' ' + t.chapterTitle + ' ' + t.previewHeaders.join(' ')).toLowerCase()
      return hay.includes(normalizedQuery)
    })
  }, [orderedTables, normalizedQuery])

  const selectedOrdered = useMemo(
    () => orderedTables.filter((t) => selectedSet.has(t.tableId)),
    [orderedTables, selectedSet],
  )

  const formulaTotal = useMemo(
    () => tables.filter((t) => t.formulaCount > 0).length,
    [tables],
  )
  const quoteTotal = useMemo(
    () => tables.filter((t) => t.isNumericOrQuote).length,
    [tables],
  )

  const groupSuggestions = useMemo(() => {
    if (combineMode !== 'by-group') return []
    const seen = new Set<string>()
    const out: string[] = []
    for (const t of selectedOrdered) {
      const val = (sheetNames[t.tableId] ?? '').trim()
      if (val !== '' && !seen.has(val)) {
        seen.add(val)
        out.push(val)
      }
    }
    return out
  }, [combineMode, selectedOrdered, sheetNames])

  const toggleTable = (tableId: string): void => {
    setSelectedSet((prev) => {
      const next = new Set(prev)
      if (next.has(tableId)) next.delete(tableId)
      else next.add(tableId)
      return next
    })
  }

  const moveTable = (tableId: string, delta: -1 | 1): void => {
    setOrderIds((prev) => {
      const idx = prev.indexOf(tableId)
      if (idx < 0) return prev
      const target = idx + delta
      if (target < 0 || target >= prev.length) return prev
      const next = [...prev]
      const [item] = next.splice(idx, 1)
      next.splice(target, 0, item)
      return next
    })
  }

  const selectAllVisible = (): void => {
    setSelectedSet((prev) => {
      const next = new Set(prev)
      for (const t of visibleTables) next.add(t.tableId)
      return next
    })
  }

  const clearAll = (): void => {
    setSelectedSet(new Set())
  }

  const selectFormulaOnly = (): void => {
    const matched = tables.filter((t) => t.formulaCount > 0).map((t) => t.tableId)
    setSelectedSet(new Set(matched))
    if (matched.length === 0) props.toast('当前项目表格中暂未包含活公式')
  }

  const selectQuoteOnly = (): void => {
    const matched = tables.filter((t) => t.isNumericOrQuote).map((t) => t.tableId)
    setSelectedSet(new Set(matched))
    if (matched.length === 0) props.toast('当前项目表格中未检测到报价或概算类表格')
  }

  const runExport = async (wantSaveToOutput: boolean): Promise<void> => {
    if (exporting || props.busy || selectedOrdered.length === 0) return
    setExporting(true)
    setExportErr('')
    try {
      const effFileName = normalizeXlsxFileInput(fileName, projectName || dirBase)
      const selection = selectedOrdered.map((t) => ({
        tableId: t.tableId,
        sheetName: (sheetNames[t.tableId] ?? '').trim() || t.defaultSheetName,
      }))
      const payload: Record<string, unknown> = {
        dialog: props.dir,
        name: effFileName,
        selection,
        combineMode,
        ...(combineMode === 'single-sheet'
          ? { singleSheetName: singleSheetName.trim() || '表格合集' }
          : {}),
        saveToOutput: wantSaveToOutput,
        download: true,
        ...(props.previewDrafts != null && Object.keys(props.previewDrafts).length > 0
          ? { drafts: props.previewDrafts }
          : {}),
      }
      const resp = await fetch(API + '/table/export-xlsx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!resp.ok) {
        let msg = 'HTTP ' + String(resp.status)
        try {
          const j = await resp.json() as { error?: string }
          if (typeof j.error === 'string' && j.error !== '') msg = j.error
        } catch { /* ignore */ }
        setExportErr(msg)
        props.toast('导出 Excel 失败：' + msg)
        return
      }
      const blob = await resp.blob()
      const sheetCount = Number(resp.headers.get('X-Sheet-Count') || '1') || 1
      const tableCount = Number(resp.headers.get('X-Table-Count') || String(selection.length)) || selection.length
      const rawSavedRel = resp.headers.get('X-Saved-Rel') || ''
      const savedRel = rawSavedRel !== '' ? decodeURIComponent(rawSavedRel) : ''
      const rawSavedName = resp.headers.get('X-Saved-Name') || ''
      const savedName = rawSavedName !== '' ? decodeURIComponent(rawSavedName) : effFileName

      triggerXlsxBlobDownload(blob, savedName)

      if (savedRel !== '') {
        setLastSaved({ rel: savedRel, name: savedName })
        props.onSavedToOutput?.({ rel: savedRel, name: savedName })
        props.toast(
          '已导出 ' + String(tableCount) + ' 张表（' + String(sheetCount) + ' 个工作表）并保存至 ' + savedRel,
        )
      } else {
        props.toast('已下载 Excel（' + String(tableCount) + ' 张表 / ' + String(sheetCount) + ' 个工作表）')
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setExportErr(msg)
      props.toast('导出 Excel 失败：' + msg)
    } finally {
      setExporting(false)
    }
  }

  const showSheetInput = combineMode === 'per-sheet' || combineMode === 'by-group'
  const disableOrderMove = normalizedQuery !== '' || exporting

  return h('div', { className: 'sw-ax-root' },
    // 顶部筛选与快选工具条
    h('div', { className: 'sw-ax-bar' },
      h('input', {
        type: 'search',
        className: 'sw-input sw-ax-search',
        placeholder: '搜索章节、表题或列名…',
        'aria-label': '搜索项目表格',
        value: query,
        onChange: (e: { target: { value: string } }) => setQuery(e.target.value),
      }),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: loading || visibleTables.length === 0,
        onClick: selectAllVisible,
      }, '全选'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: loading || selectedOrdered.length === 0,
        onClick: clearAll,
      }, '全不选'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: loading || tables.length === 0,
        title: '仅勾选包含活公式的表格（共 ' + String(formulaTotal) + ' 张）',
        onClick: selectFormulaOnly,
      }, '仅选含公式'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: loading || tables.length === 0,
        title: '仅勾选表题或列名含金额/单价/总价/概算/报价/清单/测算/投资/收益的表格（共 ' + String(quoteTotal) + ' 张）',
        onClick: selectQuoteOnly,
      }, '仅选报价/概算'),
      h('span', { className: 'sw-ax-stat' },
        '已选 ' + String(selectedOrdered.length) + ' / 共 ' + String(tables.length) + ' 张表',
      ),
    ),

    // 组合方式与输出配置条
    h('div', { className: 'sw-ax-cfg' },
      h('div', { className: 'sw-ax-cfg-row' },
        h('span', { className: 'sw-asm-cfg-lbl' }, '组合方式'),
        h('div', { className: 'sw-ax-seg', role: 'tablist', 'aria-label': 'Excel 工作表组合模式' },
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': combineMode === 'per-sheet',
            className: 'sw-ax-seg-b' + (combineMode === 'per-sheet' ? ' on' : ''),
            onClick: () => setCombineMode('per-sheet'),
          }, '每表独立 Sheet'),
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': combineMode === 'by-group',
            className: 'sw-ax-seg-b' + (combineMode === 'by-group' ? ' on' : ''),
            onClick: () => setCombineMode('by-group'),
          }, '按名称分组合并'),
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': combineMode === 'single-sheet',
            className: 'sw-ax-seg-b' + (combineMode === 'single-sheet' ? ' on' : ''),
            onClick: () => setCombineMode('single-sheet'),
          }, '合并为 1 个 Sheet'),
        ),
        combineMode === 'single-sheet'
          ? h('input', {
            type: 'text',
            className: 'sw-input sw-ax-single-in',
            placeholder: '工作表名称',
            'aria-label': '单工作表名称',
            value: singleSheetName,
            maxLength: 31,
            onChange: (e: { target: { value: string } }) => setSingleSheetName(e.target.value),
          })
          : null,
        h(InfoHelpButton, {
          compact: true,
          title: '多表组合与公式说明',
          items: [
            { label: '每表独立 Sheet', value: '每张勾选的表格独立生成一个工作表，可在行内自定义工作表名。' },
            { label: '按名称分组合并', value: '将目标 Sheet 名相同的表格按顺序纵向拼入同一工作表，不同名称自动分表。' },
            { label: '合并为 1 个 Sheet', value: '将全部勾选表格按序纵向拼入同一个工作表，表间留空行分隔。' },
            { label: '活公式自动平移', value: '同 Sheet 合并时自动加表题行并精确平移重写所有活公式与合并单元格坐标。' },
          ],
        }),
      ),
      h('div', { className: 'sw-ax-cfg-row' },
        h('span', { className: 'sw-asm-cfg-lbl' }, '输出文件'),
        h('input', {
          type: 'text',
          className: 'sw-input sw-ax-fname',
          placeholder: (projectName || dirBase) + '_表格合集.xlsx',
          'aria-label': '输出 Excel 文件名',
          value: fileName,
          onChange: (e: { target: { value: string } }) => {
            setFileName(e.target.value)
            setFileNameDirty(true)
          },
        }),
        h('label', {
          className: 'sw-asm-opt-card sw-ax-save-opt' + (saveToOutput ? ' checked' : ''),
          title: '勾选后将同步保存至项目「成果/」目录，并显示在成品列表中随时打开或管理',
        },
          h('input', {
            type: 'checkbox',
            checked: saveToOutput,
            onChange: (e: { target: { checked: boolean } }) => setSaveToOutput(e.target.checked),
          }),
          h('span', null, '同时保存到成品目录（成果/）'),
        ),
      ),
    ),

    // 按名称分组合并时的已有分组名 datalist 联想
    combineMode === 'by-group'
      ? h('datalist', { id: groupDatalistId },
        ...groupSuggestions.map((g) => h('option', { key: g, value: g })),
      )
      : null,

    // 表格清单区
    loadErr !== ''
      ? h('div', { className: 'sw-create-err', role: 'alert' }, loadErr)
      : loading
        ? h('div', { className: 'sw-form-hint' }, '正在扫描项目表格…')
        : tables.length === 0
          ? h('div', { className: 'sw-form-hint' }, '当前项目参与合稿的章节中暂未检测到 Markdown 表格。')
          : visibleTables.length === 0
            ? h('div', { className: 'sw-form-hint' }, '未找到匹配的表格，请尝试清空或调整搜索关键词。')
            : h('div', { className: 'sw-ax-list', role: 'list', 'aria-label': '可导出表格清单' },
              ...visibleTables.map((t) => {
                const checked = selectedSet.has(t.tableId)
                const fullIdx = orderIds.indexOf(t.tableId)
                const isFirst = fullIdx <= 0
                const isLast = fullIdx < 0 || fullIdx >= orderIds.length - 1
                const curSheet = sheetNames[t.tableId] ?? t.defaultSheetName
                return h('div', {
                  key: t.tableId,
                  role: 'listitem',
                  className: 'sw-ax-row' + (checked ? ' checked' : ''),
                },
                  h('input', {
                    type: 'checkbox',
                    className: 'sw-asm-chk',
                    checked,
                    'aria-label': '选择表格 ' + t.caption,
                    onChange: () => toggleTable(t.tableId),
                  }),
                  h('div', {
                    className: 'sw-ax-row-main',
                    onClick: () => toggleTable(t.tableId),
                  },
                    h('div', { className: 'sw-ax-row-top' },
                      h('span', { className: 'sw-ax-cap', title: t.caption }, t.caption),
                      h('span', { className: 'sw-ax-ch', title: '所属章节：' + t.chapterTitle }, t.chapterTitle),
                    ),
                    h('div', { className: 'sw-ax-row-sub' },
                      h('span', { className: 'sw-ax-dim' }, String(t.rows) + '行×' + String(t.cols) + '列'),
                      t.formulaCount > 0
                        ? h('span', { className: 'sw-ax-fx-badge' }, String(t.formulaCount) + ' 公式')
                        : null,
                      t.previewHeaders.length > 0
                        ? h('span', { className: 'sw-ax-hdrs', title: t.previewHeaders.join(' | ') },
                          t.previewHeaders.join(' · '),
                        )
                        : null,
                    ),
                  ),
                  checked
                    ? h('div', { className: 'sw-ax-row-r' },
                      showSheetInput
                        ? h('input', {
                          type: 'text',
                          className: 'sw-input sw-ax-sheet-in',
                          value: curSheet,
                          maxLength: 31,
                          list: combineMode === 'by-group' ? groupDatalistId : undefined,
                          placeholder: combineMode === 'by-group' ? '填同名自动合并' : '目标 Sheet 名',
                          title: combineMode === 'by-group'
                            ? '目标分组 Sheet 名（填写相同名称的表格将按序合并到同一 Sheet）'
                            : '自定义导出后的工作表名称（限 31 字符）',
                          'aria-label': '目标 Sheet 名 ' + t.caption,
                          onChange: (e: { target: { value: string } }) => {
                            const val = e.target.value
                            setSheetNames((prev) => ({ ...prev, [t.tableId]: val }))
                          },
                        })
                        : null,
                      h('div', { className: 'sw-ax-ord' },
                        h('button', {
                          type: 'button',
                          className: 'sw-mini sw-ax-ord-b',
                          disabled: disableOrderMove || isFirst,
                          title: disableOrderMove ? '清空搜索后可调整顺序' : '上移',
                          'aria-label': '上移 ' + t.caption,
                          onClick: () => moveTable(t.tableId, -1),
                        }, '↑'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini sw-ax-ord-b',
                          disabled: disableOrderMove || isLast,
                          title: disableOrderMove ? '清空搜索后可调整顺序' : '下移',
                          'aria-label': '下移 ' + t.caption,
                          onClick: () => moveTable(t.tableId, 1),
                        }, '↓'),
                      ),
                    )
                    : null,
                )
              }),
            ),

    exportErr !== ''
      ? h('div', { className: 'sw-create-err', role: 'alert' }, exportErr)
      : null,

    // 底部操作条
    h('div', { className: 'sw-ax-foot' },
      lastSaved != null
        ? h('div', { className: 'sw-ax-saved' },
          h('span', { className: 'sw-ax-saved-txt', title: lastSaved.rel }, '已存至 ' + lastSaved.rel),
          props.onOpenOutputRel != null
            ? h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => props.onOpenOutputRel?.(lastSaved.rel),
            }, '查看成品')
            : null,
        )
        : h('span', { className: 'sw-ax-hint' },
          combineMode === 'by-group'
            ? '提示：右侧填写相同 Sheet 名即可合并到同一工作表'
            : (combineMode === 'single-sheet'
              ? '提示：将按当前列表顺序纵向拼入单个工作表并平移活公式'
              : '提示：勾选表格并按需调整顺序或工作表名'),
        ),
      h('span', { className: 'sw-grow' }),
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: exporting || props.busy || selectedOrdered.length === 0,
        title: '直接下载 .xlsx 到浏览器默认下载目录，不写入项目成品目录',
        onClick: () => { void runExport(false) },
      }, '仅下载 (.xlsx)'),
      h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: exporting || props.busy || selectedOrdered.length === 0,
        title: saveToOutput
          ? '导出选中的表格为 .xlsx 并同步保存到项目「成果/」目录'
          : '导出选中的表格为 .xlsx',
        onClick: () => { void runExport(saveToOutput) },
      }, exporting
        ? '导出中…'
        : ('导出 Excel（' + String(selectedOrdered.length) + ' 张表）')),
    ),
  )
}
