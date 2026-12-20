/**
 * 全局配套材料模板库管理弹窗：挂载统一模板文档工作台 `TemplateDocWorkbench`，
 * 统一支持 Word 文档模板与 PPT 汇报模板双形态（/deliverable-templates/*），
 * Word 走自由排版（format: null，支持导入 .docx、可视化直编、表单变量、表格、图片与 ✨ AI 生成块）；
 * PPT 支持导入 .pptx、选主题新建与嵌入式 PptEditor 模板模式直编预览导出。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { SW_LIBRARY_MUTATED_EVENT } from './im-dock-state.js'
import type { ProjectFormCatalogLite } from './coverblock.js'
import type { CoverPreviewLine } from './cover-render.js'
import { fileDataUrl } from './ui-shared.js'
import { TemplateDocWorkbench, type TemplateDocItem } from './template-workbench.js'
import { PptEditor } from './ppt-editor.js'
import { PPT_ASPECT_RATIOS, PPT_ASPECT_SPECS, PPT_THEME_LIST, type PptAspectRatio, type PptThemeId } from '../pptschema.js'

export interface DeliverableTemplateEntryView {
  id: string
  name: string
  kind?: 'doc' | 'ppt'
  themeId?: PptThemeId
  aspect?: PptAspectRatio
  slideCount?: number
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
  kind?: 'doc' | 'ppt'
  template?: string
  deck?: { slides?: unknown[]; title?: string }
  lines?: CoverPreviewLine[]
  warnings?: string[]
}

type DocCreatePanelMode = 'import' | 'blank'
type PptCreatePanelMode = 'import-pptx' | 'theme'

/** 全局配套材料模板库管理弹窗（跨所有项目共用：支持 Word 文档模板与 PPT 汇报模板双形态管理） */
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
  const [pptReloadKey, setPptReloadKey] = useState(0)
  // Prompt 227 / 234：嵌入 PPT 模板保存态与保存触发桥接（统一回收到最顶栏；模板库无项目上下文，不展示 AI 一键生成）
  const [pptEditorState, setPptEditorState] = useState<{
    dirty: boolean
    saving: boolean
    exporting: boolean
    ungeneratedCount?: number
    generatingAll?: boolean
  }>({ dirty: false, saving: false, exporting: false })
  const pptSaveRef = useRef<(() => Promise<boolean>) | null>(null)
  useEffect(() => {
    setPptEditorState({ dirty: false, saving: false, exporting: false })
  }, [selId])

  // 双形态新建 / 导入面板（Word 文档 | PPT 汇报）
  const [panelOpen, setPanelOpen] = useState(false)
  const [createKind, setCreateKind] = useState<'doc' | 'ppt'>('doc')
  const [panelMode, setPanelMode] = useState<DocCreatePanelMode>('import')
  const [pptPanelMode, setPptPanelMode] = useState<PptCreatePanelMode>('import-pptx')
  const [pptThemeId, setPptThemeId] = useState<PptThemeId>('gov-blue')
  const [pptAspect, setPptAspect] = useState<PptAspectRatio>('16:9')
  const [importName, setImportName] = useState('')
  const [importFile, setImportFile] = useState<File | null>(null)
  const [blankName, setBlankName] = useState('')
  const [pptImportName, setPptImportName] = useState('')
  const [pptImportFile, setPptImportFile] = useState<File | null>(null)
  const [pptBlankName, setPptBlankName] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [actionErr, setActionErr] = useState('')
  const [actionWarnings, setActionWarnings] = useState<string[]>([])

  // 删除状态
  const [delBusy, setDelBusy] = useState(false)
  const [delErr, setDelErr] = useState('')

  const detailSeq = useRef(0)
  const previewSeq = useRef(0)
  const lastPreviewedRef = useRef<{ id: string; md: string }>({ id: '', md: '' })

  const selectedMeta = items.find((it) => it.id === selId) ?? null
  const isPptSelected = !panelOpen && selectedMeta?.kind === 'ppt'
  const dirty = selId !== '' && selectedMeta?.kind !== 'ppt' && (editName !== origName || editMd !== origMd)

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

  const selectTemplateItem = (id: string, listSnapshot?: DeliverableTemplateEntryView[]): void => {
    setPanelOpen(false)
    if (id === '') { clearSelection(); return }
    const src = listSnapshot ?? items
    const hit = src.find((it) => it.id === id)
    if (hit?.kind === 'ppt') {
      detailSeq.current += 1
      previewSeq.current += 1
      setSelId(id)
      setEditName(hit.name)
      setOrigName(hit.name)
      setEditMd('')
      setOrigMd('')
      setLines([])
      setWarnings([])
      setDetailBusy(false)
      setDetailErr('')
      setSaveErr('')
      setDelErr('')
      lastPreviewedRef.current = { id: '', md: '' }
      return
    }
    void loadDetail(id)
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

  const loadList = async (pickId?: string, skipSelectDetail = false): Promise<void> => {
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
      if (skipSelectDetail) {
        const hit = list.find((it) => it.id === want)
        if (hit != null) {
          setSelId(hit.id)
          setEditName(hit.name)
          setOrigName(hit.name)
        }
        return
      }
      selectTemplateItem(want, list)
    } catch (e: unknown) {
      setListErr(e instanceof Error ? e.message : String(e))
    } finally {
      setListBusy(false)
    }
  }

  useEffect(() => { void loadList() }, [])
  const delivLibLiveRef = useRef({ dirty: false, saving: false, selId: '' })
  delivLibLiveRef.current = { dirty, saving, selId }
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMutated = (): void => {
      if (delivLibLiveRef.current.dirty || delivLibLiveRef.current.saving) return
      void loadList(delivLibLiveRef.current.selId)
    }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
  }, [])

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
    if (selId === '' || selectedMeta?.kind === 'ppt') return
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

  // editMd 变动后 250ms 防抖自动刷新实时渲染（仅 Word 模板）
  useEffect(() => {
    if (selId === '' || detailBusy || selectedMeta?.kind === 'ppt') return
    if (lastPreviewedRef.current.id === selId && lastPreviewedRef.current.md === editMd) return
    const timer = setTimeout(() => { void doPreview() }, 250)
    return () => clearTimeout(timer)
  }, [selId, editMd, detailBusy, selectedMeta?.kind])

  const doSave = async (overrideName?: string): Promise<boolean> => {
    if (selId === '' || saving || selectedMeta?.kind === 'ppt') return false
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
    const target = items.find((it) => it.id === id)
    if (id === selId && target?.kind !== 'ppt') {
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
          if (id === selId) {
            setEditName(nextName)
            setOrigName(nextName)
            if (target?.kind === 'ppt') setPptReloadKey((v) => v + 1)
          }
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
      props.toast('已导入 Word 配套材料模板「' + importedName + '」' + (warns.length > 0 ? '；' + warns[0] : ''))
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
      const j = await apiPost<GlobalDeliverableResp>(API + '/deliverable-templates/create', { name, kind: 'doc' })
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
      props.toast('已新建 Word 配套材料模板「' + createdName + '」')
    } catch (e: unknown) {
      setActionErr(e instanceof Error ? e.message : String(e))
    } finally {
      setActionBusy(false)
    }
  }

  const doImportPptx = async (): Promise<void> => {
    const file = pptImportFile
    if (file == null) { setActionErr('先选一个 .pptx 文件'); return }
    setActionBusy(true)
    setActionErr('')
    setActionWarnings([])
    try {
      const data = await fileDataUrl(file)
      if (data === '') { setActionErr('读不到 ' + file.name + '（浏览器没给内容），换一份再试'); return }
      const name = pptImportName.trim() !== '' ? pptImportName.trim() : file.name.replace(/\.pptx$/i, '')
      const j = await apiPost<GlobalDeliverableResp>(API + '/deliverable-templates/import-pptx', {
        name,
        fileName: file.name,
        data,
      })
      if (j.ok !== true) {
        setActionWarnings(Array.isArray(j.warnings) ? j.warnings : [])
        setActionErr(String(j.error ?? '导入 PPT（.pptx）模板失败'))
        return
      }
      const nextItems = Array.isArray(j.items) ? j.items : items
      const importedId = j.id ?? ''
      const importedName = j.name ?? name
      const warns = Array.isArray(j.warnings) ? j.warnings : []
      const slideCnt = Array.isArray(j.deck?.slides) ? j.deck!.slides.length : 0
      setItems(nextItems)
      props.onChanged?.(nextItems)
      setPanelOpen(false)
      setPptImportName('')
      setPptImportFile(null)
      setActionWarnings([])
      selectTemplateItem(importedId, nextItems)
      props.toast('已导入 PPT 模板「' + importedName + '」' + (slideCnt > 0 ? `（${slideCnt} 页）` : '') + (warns.length > 0 ? '；' + warns[0] : ''))
    } catch (e: unknown) {
      setActionErr(e instanceof Error ? e.message : String(e))
    } finally {
      setActionBusy(false)
    }
  }

  const doCreatePptTemplate = async (): Promise<void> => {
    const name = pptBlankName.trim()
    if (name === '') { setActionErr('请先填写 PPT 模板名称'); return }
    setActionBusy(true)
    setActionErr('')
    setActionWarnings([])
    try {
      const j = await apiPost<GlobalDeliverableResp>(API + '/deliverable-templates/create', {
        name,
        kind: 'ppt',
        themeId: pptThemeId,
        aspect: pptAspect,
      })
      if (j.ok !== true) {
        setActionErr(String(j.error ?? '新建 PPT 模板失败'))
        return
      }
      const nextItems = Array.isArray(j.items) ? j.items : items
      const createdId = j.id ?? ''
      const createdName = j.name ?? name
      setItems(nextItems)
      props.onChanged?.(nextItems)
      setPanelOpen(false)
      setPptBlankName('')
      selectTemplateItem(createdId, nextItems)
      props.toast('已新建 PPT 模板「' + createdName + '」')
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
        selectTemplateItem(nextItems[nextIdx].id, nextItems)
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
    badge: it.kind === 'ppt' ? 'PPT' : 'Word',
    sub: it.kind === 'ppt'
      ? ('PPT 模板 · ' + (it.aspect ? it.aspect + ' · ' : '') + String(it.slideCount ?? 0) + ' 页')
      : (it.description != null && it.description !== '' ? it.description : 'Word 自由排版模板'),
  }))

  const createOverlayPanel = panelOpen
    ? h('div', {
      style: {
        maxWidth: '720px',
        width: '100%',
        margin: '16px auto',
        background: '#fff',
        border: '1px solid #e2e8f0',
        borderRadius: '10px',
        padding: '20px 22px',
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
        boxShadow: '0 2px 10px rgba(15,23,42,.04)',
      },
    },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
        h('div', null,
          h('div', { style: { fontSize: '15px', fontWeight: 700, color: '#0f172a' } }, '新建配套材料模板'),
          h('div', { className: 'sw-dim', style: { fontSize: '12px', marginTop: '2px' } },
            createKind === 'ppt'
              ? '沉淀跨项目可复用的 PPT 汇报模板（支持 16:9 / 16:10 / 4:3）：支持导入 .pptx 或选风格主题新建，所有项目可一键选用。'
              : '沉淀跨项目可复用的 Word 文档模板：纯自由排版，支持导入 .docx 或新建空白模板并插入表单变量与 AI 块。'),
        ),
        items.length > 0
          ? h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: actionBusy,
            onClick: () => { setPanelOpen(false); setActionErr(''); setActionWarnings([]) },
          }, '返回列表')
          : null,
      ),
      // 双形态分段切换：Word 文档 | PPT 汇报
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
        h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '模板类型'),
        h('div', {
          role: 'tablist',
          'aria-label': '配套材料模板类型',
          style: {
            display: 'inline-flex',
            background: '#f1f5f9',
            padding: '3px',
            borderRadius: '8px',
            border: '1px solid #e2e8f0',
            gap: '3px',
          },
        },
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': createKind === 'doc',
            disabled: actionBusy,
            onClick: () => { setCreateKind('doc'); setActionErr(''); setActionWarnings([]) },
            style: {
              padding: '5px 14px',
              borderRadius: '6px',
              border: 'none',
              cursor: 'pointer',
              fontSize: '12.5px',
              fontWeight: createKind === 'doc' ? 700 : 500,
              background: createKind === 'doc' ? '#ffffff' : 'transparent',
              color: createKind === 'doc' ? '#0f172a' : '#64748b',
              boxShadow: createKind === 'doc' ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
            },
          }, 'Word 文档'),
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': createKind === 'ppt',
            disabled: actionBusy,
            onClick: () => { setCreateKind('ppt'); setActionErr(''); setActionWarnings([]) },
            style: {
              padding: '5px 14px',
              borderRadius: '6px',
              border: 'none',
              cursor: 'pointer',
              fontSize: '12.5px',
              fontWeight: createKind === 'ppt' ? 700 : 500,
              background: createKind === 'ppt' ? '#ffffff' : 'transparent',
              color: createKind === 'ppt' ? '#0f172a' : '#64748b',
              boxShadow: createKind === 'ppt' ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
            },
          }, 'PPT 汇报'),
        ),
      ),

      createKind === 'doc'
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px' } },
            h('button', {
              type: 'button',
              disabled: actionBusy,
              onClick: () => { setPanelMode('import'); setActionErr(''); setActionWarnings([]) },
              style: {
                textAlign: 'left',
                padding: '12px',
                borderRadius: '8px',
                cursor: 'pointer',
                border: panelMode === 'import' ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                background: panelMode === 'import' ? '#eff6ff' : '#fff',
              },
            },
              h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#0f172a' } }, '导入 Word（.docx）'),
              h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '4px', lineHeight: 1.5 } },
                '保留原文档字体、字号、对齐、表格、图片与分页，纯自由排版不套主方案样式。'),
            ),
            h('button', {
              type: 'button',
              disabled: actionBusy,
              onClick: () => { setPanelMode('blank'); setActionErr(''); setActionWarnings([]) },
              style: {
                textAlign: 'left',
                padding: '12px',
                borderRadius: '8px',
                cursor: 'pointer',
                border: panelMode === 'blank' ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                background: panelMode === 'blank' ? '#eff6ff' : '#fff',
              },
            },
              h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#0f172a' } }, '新建空白模板'),
              h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '4px', lineHeight: 1.5 } },
                '从空白自由排版文档起步，可随时插入表单变量、动态表格与 ✨ AI 生成块。'),
            ),
          ),
          panelMode === 'import'
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
              h('div', {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  flexWrap: 'wrap',
                  padding: '12px 14px',
                  border: '1px dashed #93c5fd',
                  borderRadius: '8px',
                  background: '#f8fafc',
                },
              },
                h('label', { className: 'sw-btn', style: { cursor: 'pointer' } },
                  importFile == null ? '选择 .docx 文件' : '更换 .docx 文件',
                  h('input', {
                    type: 'file',
                    accept: '.docx',
                    style: { display: 'none' },
                    disabled: actionBusy,
                    onChange: (e: { target: { files: FileList | null; value: string } }) => {
                      const f = e.target.files == null ? null : e.target.files[0]
                      setImportFile(f ?? null)
                      setActionErr('')
                      if (f != null && importName.trim() === '') setImportName(f.name.replace(/\.docx$/i, ''))
                      e.target.value = ''
                    },
                  }),
                ),
                importFile != null
                  ? h('span', { style: { fontSize: '12.5px', color: '#0f172a', fontWeight: 500 } }, importFile.name)
                  : h('span', { className: 'sw-dim', style: { fontSize: '12px' } }, '选择本地 .docx 文档，将自动用文件名预填模板名称'),
              ),
              h('div', { className: 'sw-covimport-row' },
                h('input', {
                  className: 'sw-input',
                  placeholder: '模板名称（如：专家评审汇报模板）',
                  value: importName,
                  onInput: (e: { target: { value: string } }) => setImportName(e.target.value),
                }),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: actionBusy || importFile == null,
                  onClick: () => { void doImportDocx() },
                }, actionBusy ? '正在解析 Word…' : '导入并进入编辑'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: actionBusy,
                  onClick: () => { setPanelOpen(false); setActionErr(''); setActionWarnings([]) },
                }, '取消'),
              ),
            )
            : h('div', { className: 'sw-covimport-row' },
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
              }, actionBusy ? '创建中…' : '创建空白模板'),
              h('button', {
                type: 'button',
                className: 'sw-btn',
                disabled: actionBusy,
                onClick: () => { setPanelOpen(false); setActionErr(''); setActionWarnings([]) },
              }, '取消'),
            ),
        )
        : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px' } },
            h('button', {
              type: 'button',
              disabled: actionBusy,
              onClick: () => { setPptPanelMode('import-pptx'); setActionErr(''); setActionWarnings([]) },
              style: {
                textAlign: 'left',
                padding: '12px',
                borderRadius: '8px',
                cursor: 'pointer',
                border: pptPanelMode === 'import-pptx' ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                background: pptPanelMode === 'import-pptx' ? '#eff6ff' : '#fff',
              },
            },
              h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#0f172a' } }, '导入 PPT（.pptx）'),
              h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '4px', lineHeight: 1.5 } },
                '导入现有 .pptx 汇报稿，自动识别画面比例、页面结构、表格与配图，沉淀为全局可复用模板。'),
            ),
            h('button', {
              type: 'button',
              disabled: actionBusy,
              onClick: () => { setPptPanelMode('theme'); setActionErr(''); setActionWarnings([]) },
              style: {
                textAlign: 'left',
                padding: '12px',
                borderRadius: '8px',
                cursor: 'pointer',
                border: pptPanelMode === 'theme' ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                background: pptPanelMode === 'theme' ? '#eff6ff' : '#fff',
              },
            },
              h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#0f172a' } }, '选主题新建 PPT 模板'),
              h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '4px', lineHeight: 1.5 } },
                '选定画面比例与风格主题新建模板，在线微调页面后供所有项目一键复用。'),
            ),
          ),
          pptPanelMode === 'import-pptx'
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
              h('div', {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  flexWrap: 'wrap',
                  padding: '12px 14px',
                  border: '1px dashed #93c5fd',
                  borderRadius: '8px',
                  background: '#f8fafc',
                },
              },
                h('label', { className: 'sw-btn', style: { cursor: 'pointer' } },
                  pptImportFile == null ? '选择 .pptx 文件' : '更换 .pptx 文件',
                  h('input', {
                    type: 'file',
                    accept: '.pptx',
                    style: { display: 'none' },
                    disabled: actionBusy,
                    onChange: (e: { target: { files: FileList | null; value: string } }) => {
                      const f = e.target.files == null ? null : e.target.files[0]
                      setPptImportFile(f ?? null)
                      setActionErr('')
                      if (f != null && pptImportName.trim() === '') setPptImportName(f.name.replace(/\.pptx$/i, ''))
                      e.target.value = ''
                    },
                  }),
                ),
                pptImportFile != null
                  ? h('span', { style: { fontSize: '12.5px', color: '#0f172a', fontWeight: 500 } }, pptImportFile.name)
                  : h('span', { className: 'sw-dim', style: { fontSize: '12px' } }, '选择本地 .pptx 文件，将自动用文件名预填模板名称'),
              ),
              h('div', { className: 'sw-covimport-row' },
                h('input', {
                  className: 'sw-input',
                  placeholder: 'PPT 模板名称（如：政务项目立项汇报模板）',
                  value: pptImportName,
                  onInput: (e: { target: { value: string } }) => setPptImportName(e.target.value),
                }),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: actionBusy || pptImportFile == null,
                  onClick: () => { void doImportPptx() },
                }, actionBusy ? '正在解析 PPTX…' : '导入并进入编辑'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: actionBusy,
                  onClick: () => { setPanelOpen(false); setActionErr(''); setActionWarnings([]) },
                }, '取消'),
              ),
            )
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
                h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '画面比例'),
                h('div', {
                  role: 'radiogroup',
                  'aria-label': 'PPT 模板画面比例',
                  style: { display: 'inline-flex', background: '#f1f5f9', padding: '3px', borderRadius: '8px', border: '1px solid #e2e8f0', gap: '3px' },
                },
                  ...PPT_ASPECT_RATIOS.map((ar) => {
                    const on = pptAspect === ar
                    const sp = PPT_ASPECT_SPECS[ar]
                    return h('button', {
                      key: ar,
                      type: 'button',
                      role: 'radio',
                      'aria-checked': on,
                      disabled: actionBusy,
                      title: sp.desc,
                      onClick: () => setPptAspect(ar),
                      style: {
                        padding: '4px 12px',
                        borderRadius: '6px',
                        border: 'none',
                        cursor: 'pointer',
                        fontSize: '12px',
                        fontWeight: on ? 700 : 500,
                        background: on ? '#ffffff' : 'transparent',
                        color: on ? '#0f172a' : '#64748b',
                        boxShadow: on ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
                      },
                    }, sp.label)
                  }),
                ),
                h('span', { className: 'sw-dim', style: { fontSize: '11.5px' } }, PPT_ASPECT_SPECS[pptAspect].desc),
              ),
              h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px' } },
                ...PPT_THEME_LIST.map((t) => {
                  const on = pptThemeId === t.id
                  return h('button', {
                    key: t.id,
                    type: 'button',
                    disabled: actionBusy,
                    onClick: () => setPptThemeId(t.id),
                    style: {
                      textAlign: 'left',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      border: on ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                      background: on ? '#eff6ff' : '#ffffff',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '5px',
                    },
                  },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                      h('span', { style: { width: '15px', height: '15px', borderRadius: '4px', background: t.primary, display: 'inline-block' } }),
                      h('span', { style: { width: '9px', height: '9px', borderRadius: '50%', background: t.accent, display: 'inline-block' } }),
                      h('span', { style: { fontWeight: 700, fontSize: '12.5px', color: '#0f172a' } }, t.name),
                    ),
                    h('div', { className: 'sw-dim', style: { fontSize: '11.5px', lineHeight: 1.45 } }, t.desc),
                  )
                }),
              ),
              h('div', { className: 'sw-covimport-row' },
                h('input', {
                  className: 'sw-input',
                  placeholder: 'PPT 模板名称（如：专家评审汇报 PPT 模板）',
                  value: pptBlankName,
                  onInput: (e: { target: { value: string } }) => setPptBlankName(e.target.value),
                  onKeyDown: (e: KeyboardEvent) => {
                    if (e.key === 'Enter' && !actionBusy) {
                      e.preventDefault()
                      void doCreatePptTemplate()
                    }
                  },
                }),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: actionBusy || pptBlankName.trim() === '',
                  onClick: () => { void doCreatePptTemplate() },
                }, actionBusy ? '创建中…' : '创建 PPT 模板'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: actionBusy,
                  onClick: () => { setPanelOpen(false); setActionErr(''); setActionWarnings([]) },
                }, '取消'),
              ),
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
    onToast: props.toast,
    items: workbenchItems,
    selectedId: selId,
    listLoading: listBusy,
    listError: listErr,
    onRetryList: () => { void loadList() },
    onSelect: (id) => { selectTemplateItem(id) },
    primaryActionLabel: '+ 新建配套材料模板',
    primaryActionTitle: '导入 Word（.docx）/ PPT（.pptx）模板或新建空白 Word / PPT 模板',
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
    emptyCanvasText: items.length === 0 ? '点击左侧「+ 新建配套材料模板」导入 .docx / .pptx 或新建 Word / PPT 模板' : '从左侧选择一个配套材料模板查看或编辑',
    md: editMd,
    onMdChange: setEditMd,
    dirty: isPptSelected ? pptEditorState.dirty : dirty,
    saving: isPptSelected ? pptEditorState.saving : saving,
    saveDisabled: isPptSelected
      ? (!pptEditorState.dirty || pptEditorState.saving || pptEditorState.exporting)
      : (editMd.trim() === '' || editName.trim() === ''),
    onSave: () => (isPptSelected ? (pptSaveRef.current?.() ?? Promise.resolve(false)) : doSave()),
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
      if (selectedMeta?.kind === 'ppt') return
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
      '统一管理跨项目 Word 文档模板与 PPT 汇报模板，支持导入 .docx / .pptx、在线直编并在任意项目一键选用。',
    ],
    overlayPanel: panelOpen
      ? createOverlayPanel
      : (isPptSelected && selectedMeta != null
        ? h(PptEditor, {
          key: selectedMeta.id + ':' + String(pptReloadKey),
          embedded: true,
          templateMode: true,
          dir: props.dir,
          deliverableId: selectedMeta.id,
          onStateChange: setPptEditorState,
          saveTriggerRef: pptSaveRef,
          onDeleteDeliverable: async (id) => {
            const victim = workbenchItems.find((w) => w.id === id)
            if (victim != null) await doDelete(victim)
          },
          toast: props.toast,
          onUpdated: () => { void loadList(selectedMeta.id, true) },
        })
        : null),
    replaceCanvasWithOverlay: panelOpen || isPptSelected,
    overlayFlush: isPptSelected,
    keepHeaderSaveInOverlay: isPptSelected,
    allowMaximize: true,
    defaultMaximized: true,
    collapsibleSidebar: true,
    autoCollapseSidebarOnSelect: true,
  })
}
