/**
 * 全局配套材料模板库管理弹窗：挂载统一模板文档工作台 `TemplateDocWorkbench`，
 * 对接全局配套材料模板库（/deliverable-templates、/item、/create、/import-docx、/update、/preview、/delete、/asset），
 * 纯自由排版（format: null），支持跨项目新建空白模板、导入 Word、可视化直编、表单变量、表格、图片与 ✨ AI 生成块。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import type { ProjectFormCatalogLite } from './coverblock.js'
import type { CoverPreviewLine } from './cover-render.js'
import { fileDataUrl } from './ui-shared.js'
import { TemplateDocWorkbench, type TemplateDocItem } from './template-workbench.js'

export interface DeliverableTemplateEntryView {
  id: string
  name: string
  description?: string
  formatId?: string
  createdAt?: string
  updatedAt?: string
}

type GlobalDeliverableResp = {
  ok?: boolean
  error?: string
  items?: DeliverableTemplateEntryView[]
  item?: DeliverableTemplateEntryView & { template?: string }
  id?: string
  name?: string
  template?: string
  lines?: CoverPreviewLine[]
  warnings?: string[]
}

type CreatePanelMode = 'import' | 'blank'

/** 全局配套材料模板库管理弹窗（跨所有项目共用：纯自由排版，支持导入 Word、新建空白模板、可视化直编、改名与删除） */
export function DeliverableLibraryModal(props: {
  onClose: () => void
  toast: (s: string) => void
  onChanged?: (items: DeliverableTemplateEntryView[]) => void
  dir?: string
}): unknown {
  const [items, setItems] = useState<DeliverableTemplateEntryView[]>([])
  const [listBusy, setListBusy] = useState(true)
  const [listErr, setListErr] = useState('')
  const [selId, setSelId] = useState('')
  const [detailBusy, setDetailBusy] = useState(false)
  const [detailErr, setDetailErr] = useState('')
  const [formCatalog, setFormCatalog] = useState<ProjectFormCatalogLite | null>(null)
  const [editName, setEditName] = useState('')
  const [editMd, setEditMd] = useState('')
  const [origName, setOrigName] = useState('')
  const [origMd, setOrigMd] = useState('')
  const [lines, setLines] = useState<CoverPreviewLine[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [previewBusy, setPreviewBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')

  // 内联轻量新建 / 导入条（与封面管理同款风格）
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelMode, setPanelMode] = useState<CreatePanelMode>('import')
  const [importName, setImportName] = useState('')
  const [importFile, setImportFile] = useState<File | null>(null)
  const [blankName, setBlankName] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [actionErr, setActionErr] = useState('')
  const [actionWarnings, setActionWarnings] = useState<string[]>([])

  // 删除状态
  const [delBusy, setDelBusy] = useState(false)
  const [delErr, setDelErr] = useState('')

  const detailSeq = useRef(0)
  const previewSeq = useRef(0)
  const lastPreviewedRef = useRef<{ id: string; md: string }>({ id: '', md: '' })

  const dirty = selId !== '' && (editName !== origName || editMd !== origMd)

  const clearSelection = (): void => {
    setSelId('')
    setEditName('')
    setEditMd('')
    setOrigName('')
    setOrigMd('')
    setLines([])
    setWarnings([])
    setDetailErr('')
    setSaveErr('')
    setDelErr('')
    lastPreviewedRef.current = { id: '', md: '' }
  }

  const loadDetail = async (id: string): Promise<void> => {
    if (id === '') { clearSelection(); return }
    const my = ++detailSeq.current
    setSelId(id)
    setDetailBusy(true)
    setDetailErr('')
    setSaveErr('')
    try {
      const q = '?id=' + encodeURIComponent(id)
        + (props.dir != null && props.dir !== '' ? '&dialog=' + encodeURIComponent(props.dir) : '')
      const j = await apiGet<GlobalDeliverableResp>(API + '/deliverable-templates/item' + q)
      if (my !== detailSeq.current) return
      if (j.ok !== true) {
        setDetailErr(String(j.error ?? '读取配套材料模板失败'))
        return
      }
      const nextName = j.name ?? j.item?.name ?? ''
      const nextMd = j.template ?? j.item?.template ?? ''
      setEditName(nextName)
      setEditMd(nextMd)
      setOrigName(nextName)
      setOrigMd(nextMd)
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(Array.isArray(j.warnings) ? j.warnings : [])
      lastPreviewedRef.current = { id, md: nextMd }
    } catch (e: unknown) {
      if (my === detailSeq.current) setDetailErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === detailSeq.current) setDetailBusy(false)
    }
  }

  const loadList = async (pickId?: string): Promise<void> => {
    setListBusy(true)
    setListErr('')
    try {
      const j = await apiGet<GlobalDeliverableResp>(API + '/deliverable-templates')
      if (j.ok !== true) {
        setListErr(String(j.error ?? '读取配套材料模板库失败'))
        return
      }
      const list = Array.isArray(j.items) ? j.items : []
      setItems(list)
      props.onChanged?.(list)
      if (list.length === 0) {
        clearSelection()
        return
      }
      const want = pickId != null && pickId !== '' && list.some((it) => it.id === pickId)
        ? pickId
        : (selId !== '' && list.some((it) => it.id === selId) ? selId : list[0].id)
      void loadDetail(want)
    } catch (e: unknown) {
      setListErr(e instanceof Error ? e.message : String(e))
    } finally {
      setListBusy(false)
    }
  }

  useEffect(() => { void loadList() }, [])

  // 加载项目表单目录（用于变量与动态表单表格插入）
  useEffect(() => {
    let alive = true
    const catUrl = API + '/cover/form-catalog' + (props.dir != null && props.dir !== '' ? '?dialog=' + encodeURIComponent(props.dir) : '')
    void apiGet<{ ok?: boolean; fields?: ProjectFormCatalogLite['fields']; tables?: ProjectFormCatalogLite['tables'] }>(catUrl)
      .then((j) => {
        if (!alive || j.ok !== true) return
        setFormCatalog({
          fields: Array.isArray(j.fields) ? j.fields : [],
          tables: Array.isArray(j.tables) ? j.tables : [],
        })
      })
      .catch(() => {})
    return () => { alive = false }
  }, [props.dir])

  const doPreview = async (snapMdOverride?: string): Promise<void> => {
    if (selId === '') return
    const my = ++previewSeq.current
    const snapId = selId
    const snapMd = snapMdOverride ?? editMd
    setPreviewBusy(true)
    setSaveErr('')
    try {
      const j = await apiPost<GlobalDeliverableResp>(API + '/deliverable-templates/preview', {
        id: snapId,
        template: snapMd,
        ...(props.dir != null && props.dir !== '' ? { dialog: props.dir } : {}),
      })
      if (my !== previewSeq.current) return
      if (j.ok !== true) { setSaveErr(String(j.error ?? '预览失败')); return }
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(Array.isArray(j.warnings) ? j.warnings : [])
      lastPreviewedRef.current = { id: snapId, md: snapMd }
    } catch (e: unknown) {
      if (my === previewSeq.current) setSaveErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === previewSeq.current) setPreviewBusy(false)
    }
  }

  // editMd 变动后 250ms 防抖自动刷新实时渲染
  useEffect(() => {
    if (selId === '' || detailBusy) return
    if (lastPreviewedRef.current.id === selId && lastPreviewedRef.current.md === editMd) return
    const timer = setTimeout(() => { void doPreview() }, 250)
    return () => clearTimeout(timer)
  }, [selId, editMd, detailBusy])

  const doSave = async (overrideName?: string): Promise<boolean> => {
    if (selId === '' || saving) return false
    const nextName = (overrideName ?? editName).trim()
    if (nextName === '') { setSaveErr('模板名称不能为空'); return false }
    if (editMd.trim() === '') { setSaveErr('模板内容不能为空'); return false }
    setSaving(true)
    setSaveErr('')
    try {
      const j = await apiPost<GlobalDeliverableResp>(API + '/deliverable-templates/update', {
        id: selId,
        name: nextName,
        template: editMd,
      })
      if (j.ok !== true) { setSaveErr(String(j.error ?? '保存失败')); return false }
      const nextItems = Array.isArray(j.items) ? j.items : items
      setItems(nextItems)
      props.onChanged?.(nextItems)
      const savedName = j.name ?? j.item?.name ?? nextName
      const savedMd = typeof j.template === 'string' ? j.template : editMd
      setEditName(savedName)
      setEditMd(savedMd)
      setOrigName(savedName)
      setOrigMd(savedMd)
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(Array.isArray(j.warnings) ? j.warnings : [])
      lastPreviewedRef.current = { id: selId, md: savedMd }
      props.toast('已保存配套材料模板（' + savedName + '）')
      return true
    } catch (e: unknown) {
      setSaveErr(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setSaving(false)
    }
  }

  const doRename = (id: string, nextName: string): void => {
    if (id === selId) {
      setEditName(nextName)
      void doSave(nextName)
      return
    }
    void (async () => {
      try {
        const j = await apiPost<GlobalDeliverableResp>(API + '/deliverable-templates/update', {
          id,
          name: nextName,
        })
        if (j.ok === true && Array.isArray(j.items)) {
          setItems(j.items)
          props.onChanged?.(j.items)
          props.toast('已重命名配套材料模板为「' + nextName + '」')
        }
      } catch { /* ignore */ }
    })()
  }

  const doImportDocx = async (): Promise<void> => {
    const file = importFile
    if (file == null) { setActionErr('先选一个 .docx 文件'); return }
    setActionBusy(true)
    setActionErr('')
    setActionWarnings([])
    try {
      const data = await fileDataUrl(file)
      if (data === '') { setActionErr('读不到 ' + file.name + '（浏览器没给内容），换一份再试'); return }
      const name = importName.trim() !== '' ? importName.trim() : file.name.replace(/\.docx$/i, '')
      const j = await apiPost<GlobalDeliverableResp>(API + '/deliverable-templates/import-docx', {
        name,
        filename: file.name,
        data,
        ...(props.dir != null && props.dir !== '' ? { dialog: props.dir } : {}),
      })
      if (j.ok !== true) {
        setActionWarnings(Array.isArray(j.warnings) ? j.warnings : [])
        setActionErr(String(j.error ?? '导入失败'))
        return
      }
      const nextItems = Array.isArray(j.items) ? j.items : items
      const importedId = j.id ?? ''
      const importedName = j.name ?? name
      const importedMd = j.template ?? ''
      const warns = Array.isArray(j.warnings) ? j.warnings : []
      setItems(nextItems)
      props.onChanged?.(nextItems)
      setSelId(importedId)
      setEditName(importedName)
      setEditMd(importedMd)
      setOrigName(importedName)
      setOrigMd(importedMd)
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(warns)
      setDetailErr('')
      setSaveErr('')
      lastPreviewedRef.current = { id: importedId, md: importedMd }
      setPanelOpen(false)
      setImportName('')
      setImportFile(null)
      setActionWarnings([])
      props.toast('已导入配套材料模板「' + importedName + '」' + (warns.length > 0 ? '；' + warns[0] : ''))
    } catch (e: unknown) {
      setActionErr(e instanceof Error ? e.message : String(e))
    } finally {
      setActionBusy(false)
    }
  }

  const doCreateBlank = async (): Promise<void> => {
    const name = blankName.trim()
    if (name === '') { setActionErr('请先填写模板名称'); return }
    setActionBusy(true)
    setActionErr('')
    setActionWarnings([])
    try {
      const j = await apiPost<GlobalDeliverableResp>(API + '/deliverable-templates/create', { name })
      if (j.ok !== true) {
        setActionErr(String(j.error ?? '新建失败'))
        return
      }
      const nextItems = Array.isArray(j.items) ? j.items : items
      const createdId = j.id ?? ''
      const createdName = j.name ?? name
      const createdMd = j.template ?? ''
      setItems(nextItems)
      props.onChanged?.(nextItems)
      setSelId(createdId)
      setEditName(createdName)
      setEditMd(createdMd)
      setOrigName(createdName)
      setOrigMd(createdMd)
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(Array.isArray(j.warnings) ? j.warnings : [])
      setDetailErr('')
      setSaveErr('')
      lastPreviewedRef.current = { id: createdId, md: createdMd }
      setPanelOpen(false)
      setBlankName('')
      props.toast('已新建配套材料模板「' + createdName + '」')
    } catch (e: unknown) {
      setActionErr(e instanceof Error ? e.message : String(e))
    } finally {
      setActionBusy(false)
    }
  }

  const doDelete = async (victim: TemplateDocItem): Promise<void> => {
    if (delBusy) return
    const oldIdx = items.findIndex((it) => it.id === victim.id)
    setDelBusy(true)
    setDelErr('')
    try {
      const j = await apiPost<GlobalDeliverableResp>(API + '/deliverable-templates/delete', { id: victim.id })
      if (j.ok !== true) { setDelErr(String(j.error ?? '删除失败')); return }
      const nextItems = Array.isArray(j.items) ? j.items : items.filter((it) => it.id !== victim.id)
      setItems(nextItems)
      props.onChanged?.(nextItems)
      props.toast('已删除全局配套材料模板「' + victim.name + '」')
      if (nextItems.length === 0) {
        clearSelection()
      } else {
        const nextIdx = oldIdx < 0 ? 0 : Math.min(oldIdx, nextItems.length - 1)
        void loadDetail(nextItems[nextIdx].id)
      }
    } catch (e: unknown) {
      setDelErr(e instanceof Error ? e.message : String(e))
    } finally {
      setDelBusy(false)
    }
  }

  const workbenchItems: TemplateDocItem[] = items.map((it) => ({
    id: it.id,
    name: it.name,
    sub: it.description != null && it.description !== '' ? it.description : '自由排版模板',
  }))

  const createOverlayPanel = panelOpen
    ? h('div', { className: 'sw-covimport' },
      h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', marginBottom: '6px' } },
        h('button', {
          type: 'button',
          className: 'sw-btn' + (panelMode === 'import' ? ' pri' : ''),
          disabled: actionBusy,
          onClick: () => { setPanelMode('import'); setActionErr(''); setActionWarnings([]) },
        }, '+ 导入 Word 模板（.docx）'),
        h('button', {
          type: 'button',
          className: 'sw-btn' + (panelMode === 'blank' ? ' pri' : ''),
          disabled: actionBusy,
          onClick: () => { setPanelMode('blank'); setActionErr(''); setActionWarnings([]) },
        }, '新建空白模板'),
      ),
      panelMode === 'import'
        ? h('div', null,
          h('div', { className: 'sw-form-hint', style: { margin: '0 0 6px' } },
            '导入 Word（.docx）到全局配套材料模板库：保留原有文字、字号、对齐、空行、表格、图片、分页与横/纵向，纯自由排版不套主方案样式。'),
          h('div', { className: 'sw-covimport-row' },
            h('input', {
              className: 'sw-input',
              placeholder: '模板名称（如：专家评审汇报模板）',
              value: importName,
              onInput: (e: { target: { value: string } }) => setImportName(e.target.value),
            }),
            h('label', { className: 'sw-btn' },
              importFile == null ? '选择 .docx' : importFile.name,
              h('input', {
                type: 'file',
                accept: '.docx',
                style: { display: 'none' },
                disabled: actionBusy,
                onChange: (e: { target: { files: FileList | null; value: string } }) => {
                  const f = e.target.files == null ? null : e.target.files[0]
                  setImportFile(f ?? null)
                  if (f != null && importName.trim() === '') setImportName(f.name.replace(/\.docx$/i, ''))
                  e.target.value = ''
                },
              }),
            ),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: actionBusy,
              onClick: () => { void doImportDocx() },
            }, actionBusy ? '导入中…' : '导入'),
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: actionBusy,
              onClick: () => { setPanelOpen(false); setActionErr(''); setActionWarnings([]) },
            }, '取消'),
          ),
        )
        : h('div', null,
          h('div', { className: 'sw-form-hint', style: { margin: '0 0 6px' } },
            '新建空白全局配套材料模板：纯自由排版，可自由插入段落、表格、图片、表单变量与 ✨ AI 生成块，供所有项目复用。'),
          h('div', { className: 'sw-covimport-row' },
            h('input', {
              className: 'sw-input',
              placeholder: '模板名称（如：立项申请简报模板）',
              value: blankName,
              onInput: (e: { target: { value: string } }) => setBlankName(e.target.value),
              onKeyDown: (e: KeyboardEvent) => {
                if (e.key === 'Enter' && !actionBusy) {
                  e.preventDefault()
                  void doCreateBlank()
                }
              },
            }),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: actionBusy || blankName.trim() === '',
              onClick: () => { void doCreateBlank() },
            }, actionBusy ? '创建中…' : '创建'),
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: actionBusy,
              onClick: () => { setPanelOpen(false); setActionErr(''); setActionWarnings([]) },
            }, '取消'),
          ),
        ),
      actionErr === '' ? null : h('div', { className: 'sw-ferr', role: 'alert' }, actionErr),
      actionWarnings.length === 0
        ? null
        : h('div', { className: 'sw-covwarn' }, ...actionWarnings.slice(0, 6).map((w, i) => h('div', { key: i }, '· ' + w))),
    )
    : null

  return h(TemplateDocWorkbench, {
    title: '配套材料',
    entityLabel: '配套材料模板',
    onClose: props.onClose,
    items: workbenchItems,
    selectedId: selId,
    listLoading: listBusy,
    listError: listErr,
    onRetryList: () => { void loadList() },
    onSelect: (id) => { void loadDetail(id) },
    primaryActionLabel: '+ 导入 Word 模板（.docx）',
    primaryActionTitle: '导入 Word 模板（.docx）或新建空白全局配套材料模板',
    primaryActionDisabled: actionBusy,
    onPrimaryAction: () => {
      setPanelOpen((v) => !v)
      setActionErr('')
      setActionWarnings([])
    },
    onRename: doRename,
    activeDisplayName: editName,
    onDelete: doDelete,
    deleteConfirmDesc: (item) => '确定删除配套材料模板「' + item.name + '」？仅删全局模板库，不影响已有项目里的配套材料副本。',
    deleting: delBusy,
    deleteError: delErr,
    emptyListText: '还没有全局配套材料模板',
    emptyCanvasText: items.length === 0 ? '点击左侧导入 Word 模板（.docx）或新建空白模板' : '从左侧选择一个配套材料模板查看或编辑',
    md: editMd,
    onMdChange: setEditMd,
    dirty,
    saving,
    saveDisabled: editMd.trim() === '' || editName.trim() === '',
    onSave: () => doSave(),
    onDiscard: () => { setEditName(origName); setEditMd(origMd) },
    saveError: saveErr,
    detailLoading: detailBusy,
    detailError: detailErr,
    onRetryDetail: () => { void loadDetail(selId) },
    warnings,
    rawPlaceholder: '【段落|字号=16pt|加粗|居中】{{project.name}} 配套材料\n\n【段落】建设单位：{{project.owner}}\n\n{{ai: 核心结论 | 概括核心亮点与投资效益}}',
    defaultFitMode: 'width',
    previewLines: lines,
    previewBusy,
    onRequestPreview: (md) => {
      if (lastPreviewedRef.current.id !== selId || lastPreviewedRef.current.md !== md) {
        void doPreview(md)
      }
    },
    format: null,
    formCatalog,
    enableAiBlock: true,
    helpTitle: '全局配套材料模板库说明',
    helpItems: [
      { label: '模板总数', value: String(items.length) + ' 份' },
      '支持导入 Word (.docx) 或新建空白全局配套材料模板，跨所有项目一键选用。',
    ],
    overlayPanel: createOverlayPanel,
  })
}
