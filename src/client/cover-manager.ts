/**
 * 封面管理与项目封面弹窗：均挂载统一模板文档工作台 `TemplateDocWorkbench`，
 *  - `CoverLibraryModal`：对接全局封面库（/cover、/cover/preview、/cover/update、/cover/import、/cover/delete）；
 *  - `ProjectCoverModal`：项目内统一封面编辑工作台（表单「编辑封面…」与合稿全文预览「编辑封面」共用），
 *    支持保存到本项目（POST /cover）、从封面管理选用/切换/拉取最新模板、导入 Word 封面、
 *    实值态|占位态切换，以及一键「存入模板库」（POST /cover/save-from-project）回传至全局封面管理。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { SW_LIBRARY_MUTATED_EVENT } from './im-dock-state.js'
import type { CoverChapterOptionLite, ProjectFormCatalogLite } from './coverblock.js'
import { requestEditorAiBlockGenerate } from './ai-block-popover.js'
import type { CoverPreviewLine } from './cover-render.js'
import { fileDataUrl } from './ui-shared-base.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { TemplateDocWorkbench, type TemplateDocItem } from './template-workbench.js'

export type CoverEntryView = { id: string; name: string; lineCount?: number; updatedAt?: string; sourceName?: string }

/** 全局封面/固定模板库管理弹窗（跨所有项目共用：导入 Word 模板、可视化直编、表单变量/动态表格/AI 块、改名与删除） */
export function CoverLibraryModal(props: {
  onClose: () => void
  toast: (s: string) => void
  onChanged?: (covers: CoverEntryView[]) => void
  dir?: string
  initialCoverId?: string
}): unknown {
  type GlobalCoverResp = {
    ok?: boolean
    error?: string
    covers?: CoverEntryView[]
    cover?: CoverEntryView
    id?: string
    name?: string
    md?: string
    lines?: CoverPreviewLine[]
    warnings?: string[]
  }

  const [covers, setCovers] = useState<CoverEntryView[]>([])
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
  const [aiSlotValues, setAiSlotValues] = useState<Record<string, string>>({})
  const [aiGeneratingKeys, setAiGeneratingKeys] = useState<string[]>([])

  const handleGenerateLibAiSlot = async (slot: { key: string; prompt: string; deps: string[] }): Promise<void> => {
    const key = slot.key.trim() || 'AI段落'
    setAiGeneratingKeys((prev) => (prev.includes(key) ? prev : [...prev, key]))
    try {
      const r = await requestEditorAiBlockGenerate({
        dialog: props.dir,
        blockName: key,
        prompt: slot.prompt.trim() || ('围绕「' + key + '」撰写封面模板内容'),
        deps: slot.deps,
        docContext: editMd,
      })
      if (r.ok && r.text != null) {
        setAiSlotValues((prev) => ({ ...prev, [key]: r.text! }))
        props.toast('✨ 已生成 AI段落「' + key + '」')
      } else {
        props.toast('AI 生成失败：' + (r.error ?? '未知错误'))
      }
    } finally {
      setAiGeneratingKeys((prev) => prev.filter((k) => k !== key))
    }
  }

  // 内联导入条
  const [importOpen, setImportOpen] = useState(false)
  const [importName, setImportName] = useState('')
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [importErr, setImportErr] = useState('')
  const [importWarnings, setImportWarnings] = useState<string[]>([])

  // 删除状态
  const [delBusy, setDelBusy] = useState(false)
  const [delErr, setDelErr] = useState('')

  const detailSeq = useRef(0)
  const previewSeq = useRef(0)
  const lastPreviewedRef = useRef<{ id: string; md: string }>({ id: '', md: '' })

  const dirty = selId !== '' && (editName !== origName || editMd !== origMd)

  const clearSelection = (): void => {
    detailSeq.current += 1
    previewSeq.current += 1
    setPreviewBusy(false)
    setSelId('')
    setEditName('')
    setEditMd('')
    setOrigName('')
    setOrigMd('')
    setLines([])
    setWarnings([])
    setAiSlotValues({})
    setAiGeneratingKeys([])
    setDetailErr('')
    setSaveErr('')
    setDelErr('')
    lastPreviewedRef.current = { id: '', md: '' }
  }

  const loadDetail = async (id: string): Promise<void> => {
    if (id === '') { clearSelection(); return }
    const my = ++detailSeq.current
    previewSeq.current += 1
    setPreviewBusy(false)
    setSelId(id)
    setDetailBusy(true)
    setDetailErr('')
    setSaveErr('')
    setEditMd('')
    setLines([])
    setWarnings([])
    setAiSlotValues({})
    setAiGeneratingKeys([])
    lastPreviewedRef.current = { id: '', md: '' }
    try {
      const j = await apiGet<GlobalCoverResp>(API + '/cover?id=' + encodeURIComponent(id))
      if (my !== detailSeq.current) return
      if (j.ok !== true) {
        setDetailErr(String(j.error ?? '读取封面失败'))
        return
      }
      const nextName = j.name ?? j.cover?.name ?? ''
      const nextMd = j.md ?? ''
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
      const j = await apiGet<GlobalCoverResp>(API + '/cover')
      if (j.ok !== true) {
        setListErr(String(j.error ?? '读取封面列表失败'))
        return
      }
      const list = Array.isArray(j.covers) ? j.covers : []
      setCovers(list)
      props.onChanged?.(list)
      if (list.length === 0) {
        clearSelection()
        return
      }
      const want = pickId != null && pickId !== '' && list.some((c) => c.id === pickId)
        ? pickId
        : (selId !== '' && list.some((c) => c.id === selId) ? selId : list[0].id)
      void loadDetail(want)
    } catch (e: unknown) {
      setListErr(e instanceof Error ? e.message : String(e))
    } finally {
      setListBusy(false)
    }
  }

  useEffect(() => { void loadList(props.initialCoverId) }, [])
  const coverLibLiveRef = useRef({ dirty: false, saving: false, selId: '' })
  coverLibLiveRef.current = { dirty, saving, selId }
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMutated = (): void => {
      if (coverLibLiveRef.current.dirty || coverLibLiveRef.current.saving) return
      void loadList(coverLibLiveRef.current.selId)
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
    if (selId === '') return
    const my = ++previewSeq.current
    const snapId = selId
    const snapMd = snapMdOverride ?? editMd
    setPreviewBusy(true)
    setSaveErr('')
    try {
      const hasDir = props.dir != null && props.dir !== ''
      const j = await apiPost<GlobalCoverResp>(API + '/cover/preview', {
        source: 'library',
        id: snapId,
        md: snapMd,
        renderMode: hasDir ? 'values' : 'placeholder',
        ...(hasDir ? { dialog: props.dir } : {}),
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
    if (nextName === '') { setSaveErr('封面名称不能为空'); return false }
    if (editMd.trim() === '') { setSaveErr('封面 MD 不能为空'); return false }
    previewSeq.current += 1
    setPreviewBusy(false)
    setSaving(true)
    setSaveErr('')
    try {
      const j = await apiPost<GlobalCoverResp>(API + '/cover/update', {
        id: selId,
        name: nextName,
        md: editMd,
      })
      if (j.ok !== true) { setSaveErr(String(j.error ?? '保存失败')); return false }
      const nextCovers = Array.isArray(j.covers) ? j.covers : covers
      setCovers(nextCovers)
      props.onChanged?.(nextCovers)
      const savedName = j.cover?.name ?? nextName
      const savedMd = typeof j.md === 'string' ? j.md : editMd
      setEditName(savedName)
      setEditMd(savedMd)
      setOrigName(savedName)
      setOrigMd(savedMd)
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(Array.isArray(j.warnings) ? j.warnings : [])
      lastPreviewedRef.current = { id: selId, md: savedMd }
      props.toast('已保存封面（' + savedName + '）')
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
        const cur = await apiGet<GlobalCoverResp>(API + '/cover?id=' + encodeURIComponent(id))
        if (cur.ok !== true) return
        const j = await apiPost<GlobalCoverResp>(API + '/cover/update', { id, name: nextName, md: cur.md ?? '' })
        if (j.ok === true && Array.isArray(j.covers)) {
          setCovers(j.covers)
          props.onChanged?.(j.covers)
          props.toast('已重命名封面为「' + nextName + '」')
        }
      } catch { /* ignore */ }
    })()
  }

  const doImport = async (): Promise<void> => {
    const file = importFile
    if (file == null) { setImportErr('先选一个 .docx 文件'); return }
    previewSeq.current += 1
    setPreviewBusy(false)
    setImportBusy(true)
    setImportErr('')
    setImportWarnings([])
    try {
      const data = await fileDataUrl(file)
      if (data === '') { setImportErr('读不到 ' + file.name + '（浏览器没给内容），换一份再试'); return }
      const name = importName.trim() !== '' ? importName.trim() : file.name.replace(/\.docx$/i, '')
      const j = await apiPost<GlobalCoverResp>(API + '/cover/import', {
        name,
        filename: file.name,
        data,
      })
      if (j.ok !== true) {
        setImportWarnings(Array.isArray(j.warnings) ? j.warnings : [])
        setImportErr(String(j.error ?? '导入失败'))
        return
      }
      const nextCovers = Array.isArray(j.covers) ? j.covers : covers
      const importedId = j.id ?? ''
      const importedName = j.name ?? name
      const warns = Array.isArray(j.warnings) ? j.warnings : []
      setCovers(nextCovers)
      props.onChanged?.(nextCovers)
      setSelId(importedId)
      const importedMd = j.md ?? ''
      setEditName(importedName)
      setEditMd(importedMd)
      setOrigName(importedName)
      setOrigMd(importedMd)
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(warns)
      setAiSlotValues({})
      setAiGeneratingKeys([])
      setDetailErr('')
      setSaveErr('')
      lastPreviewedRef.current = { id: importedId, md: importedMd }
      setImportOpen(false)
      setImportName('')
      setImportFile(null)
      setImportWarnings([])
      props.toast('已导入封面「' + importedName + '」' + (warns.length > 0 ? '；' + warns[0] : ''))
    } catch (e: unknown) {
      setImportErr(e instanceof Error ? e.message : String(e))
    } finally {
      setImportBusy(false)
    }
  }

  const doDelete = async (victim: TemplateDocItem): Promise<void> => {
    if (delBusy) return
    const oldIdx = covers.findIndex((c) => c.id === victim.id)
    setDelBusy(true)
    setDelErr('')
    try {
      const j = await apiPost<GlobalCoverResp>(API + '/cover/delete', { id: victim.id })
      if (j.ok !== true) { setDelErr(String(j.error ?? '删除失败')); return }
      const nextCovers = Array.isArray(j.covers) ? j.covers : covers.filter((c) => c.id !== victim.id)
      setCovers(nextCovers)
      props.onChanged?.(nextCovers)
      props.toast('已删除全局封面「' + victim.name + '」')
      if (nextCovers.length === 0) {
        clearSelection()
      } else {
        const nextIdx = oldIdx < 0 ? 0 : Math.min(oldIdx, nextCovers.length - 1)
        void loadDetail(nextCovers[nextIdx].id)
      }
    } catch (e: unknown) {
      setDelErr(e instanceof Error ? e.message : String(e))
    } finally {
      setDelBusy(false)
    }
  }

  const workbenchItems: TemplateDocItem[] = covers.map((c) => ({
    id: c.id,
    name: c.name,
    sub: c.sourceName != null && c.sourceName !== '' ? c.sourceName : '自定义模板',
  }))

  const importPanel = importOpen
    ? h('div', { className: 'sw-covimport' },
      h('div', { className: 'sw-form-hint', style: { margin: 0 } },
        '导入 Word 封面（.docx）到封面管理：标题、正文、对齐方式、空行、表格、图片、分页与横/纵向都会转成封面 MD。'),
      h('div', { className: 'sw-covimport-row' },
        h('input', {
          className: 'sw-input',
          placeholder: '封面名称（如：示例科技封面）',
          value: importName,
          onInput: (e: { target: { value: string } }) => setImportName(e.target.value),
        }),
        h('label', { className: 'sw-btn' },
          importFile == null ? '选择 .docx' : importFile.name,
          h('input', {
            type: 'file',
            accept: '.docx',
            style: { display: 'none' },
            disabled: importBusy,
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
          disabled: importBusy,
          onClick: () => { void doImport() },
        }, importBusy ? '导入中…' : '导入'),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: importBusy,
          onClick: () => { setImportOpen(false); setImportErr(''); setImportWarnings([]) },
        }, '取消'),
      ),
      importErr === '' ? null : h('div', { className: 'sw-ferr', role: 'alert' }, importErr),
      importWarnings.length === 0
        ? null
        : h('div', { className: 'sw-covwarn' }, ...importWarnings.slice(0, 6).map((w, i) => h('div', { key: i }, '· ' + w))),
    )
    : null

  return h(TemplateDocWorkbench, {
    title: '封面管理',
    entityLabel: '封面',
    allowMaximize: true,
    onClose: props.onClose,
    onToast: props.toast,
    items: workbenchItems,
    selectedId: selId,
    listLoading: listBusy,
    listError: listErr,
    onRetryList: () => { void loadList() },
    onSelect: (id) => { void loadDetail(id) },
    primaryActionLabel: '+ 新增封面',
    primaryActionTitle: '导入一份 Word 封面（.docx）：支持文字、对齐、空行、表格、图片、分页与横/纵向',
    primaryActionDisabled: importBusy,
    onPrimaryAction: () => {
      setImportOpen((v) => !v)
      setImportErr('')
      setImportWarnings([])
    },
    primaryActionItems: [
      {
        key: 'import-docx',
        label: '导入 Word 封面 (.docx)',
        desc: '自动识别标题、正文、表格、图片与横/纵向分节',
        disabled: importBusy,
        onSelect: () => {
          setImportOpen(true)
          setImportErr('')
          setImportWarnings([])
        },
      },
    ],
    onRename: doRename,
    activeDisplayName: editName,
    onDelete: doDelete,
    deleteConfirmDesc: (item) => '确定删除封面「' + item.name + '」？只删封面管理中的模板，已有项目保存过的封面副本不受影响。',
    deleting: delBusy,
    deleteError: delErr,
    emptyListText: '还没有封面模板',
    emptyCanvasText: covers.length === 0 ? '点击左侧导入 Word 封面' : '从左侧选择一个封面模板查看或编辑',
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
    rawPlaceholder: '【封面大标题】{{project.name}}\n【封面副标题】可行性研究报告暨初步设计方案\n【封面空行】\n【封内正文】建设单位：{{project.owner}}\n【封内正文】{{doc.date}}',
    defaultFitMode: 'page',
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
    aiSlotValues,
    aiGeneratingKeys,
    onRegenerateAiSlot: (slot) => { void handleGenerateLibAiSlot(slot) },
    onUpdateAiSlotValue: (key, val) => setAiSlotValues((prev) => ({ ...prev, [key]: val })),
    helpTitle: '封面管理说明',
    helpItems: [
      { label: '模板总数', value: String(covers.length) + ' 份' },
      '按真实 A4 尺寸排版，支持导入 Word (.docx) 封面、表格、图片与横/纵向分节。',
      '修改全局封面模板不影响已有项目保存过的封面副本。',
    ],
    overlayPanel: importPanel,
    onCloseOverlay: importOpen
      ? () => {
        if (!importBusy) {
          setImportOpen(false)
          setImportErr('')
          setImportWarnings([])
        }
      }
      : undefined,
  })
}

export interface ProjectCoverModalProps {
  dir: string
  /** 可选：按表单当前所选封面类型初始化（未传时默认加载项目当前封面） */
  initialType?: string
  /** 可选：外部版本回滚刷新序号（递增且当前无未保存改动时自动重载最新封面） */
  refreshSeq?: number
  toast: (s: string) => void
  onClose: () => void
  /** 可选：打开主「版本管理」并自动定位选中文档封面 */
  onOpenVersions?: () => void
  /** 保存到本项目成功后通知外层刷新（如表单同步 cover.type / 合稿预览原地刷新） */
  onSaved?: (info: { id: string; name: string; covers: CoverEntryView[] }) => void
  /** 全局封面库变更（存入模板库 / 导入新封面）时通知外层刷新下拉列表 */
  onCoversChanged?: (covers: CoverEntryView[]) => void
}

const PROJECT_COVER_ITEM_ID = '__project_cover__'

/** 项目封面统一编辑工作台（表单与合稿全文预览共用，挂载与封面管理/配套材料同源的 TemplateDocWorkbench） */
export function ProjectCoverModal(props: ProjectCoverModalProps): unknown {
  type ProjectCoverResp = {
    ok?: boolean
    error?: string
    covers?: CoverEntryView[]
    cover?: CoverEntryView
    current?: { id: string; name: string } | null
    source?: 'project' | 'library' | 'preset' | 'none'
    id?: string
    name?: string
    md?: string
    lines?: CoverPreviewLine[]
    warnings?: string[]
    copiedAssets?: string[]
    overwritten?: boolean
    currentVersion?: number
    versionCount?: number
  }

  const [covers, setCovers] = useState<CoverEntryView[]>([])
  const [loading, setLoading] = useState(true)
  const [loadErr, setLoadErr] = useState('')
  const [formCatalog, setFormCatalog] = useState<ProjectFormCatalogLite | null>(null)
  const [coverSource, setCoverSource] = useState<'project' | 'library' | 'preset' | 'none'>('none')
  const [origCoverSource, setOrigCoverSource] = useState<'project' | 'library' | 'preset' | 'none'>('none')
  const [coverId, setCoverId] = useState('')
  const [origCoverId, setOrigCoverId] = useState('')
  const [coverName, setCoverName] = useState('')
  const [origCoverName, setOrigCoverName] = useState('')
  const [editMd, setEditMd] = useState('')
  const [origMd, setOrigMd] = useState('')
  const [pulledLib, setPulledLib] = useState(false)
  const [renderMode, setRenderMode] = useState<'values' | 'placeholder'>('values')
  const [lines, setLines] = useState<CoverPreviewLine[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [previewBusy, setPreviewBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [pullBusy, setPullBusy] = useState(false)

  // 选用 / 切换封面模板 + 导入 Word 面板
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerTab, setPickerTab] = useState<'library' | 'import'>('library')
  const [importName, setImportName] = useState('')
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [importErr, setImportErr] = useState('')
  const [importWarnings, setImportWarnings] = useState<string[]>([])

  // 存入模板库确认/命名小层
  const [saveLibOpen, setSaveLibOpen] = useState(false)
  const [saveLibMode, setSaveLibMode] = useState<'overwrite' | 'new'>('new')
  const [saveLibName, setSaveLibName] = useState('')
  const [saveLibBusy, setSaveLibBusy] = useState(false)
  const [saveLibErr, setSaveLibErr] = useState('')
  const [chapters, setChapters] = useState<CoverChapterOptionLite[]>([])
  const [aiSlotValues, setAiSlotValues] = useState<Record<string, string>>({})
  const [aiGeneratingKeys, setAiGeneratingKeys] = useState<string[]>([])
  const [coverEpoch, setCoverEpoch] = useState(0)
  const [currentVersion, setCurrentVersion] = useState(0)
  const [versionCount, setVersionCount] = useState(0)

  useEffect(() => {
    let alive = true
    if (props.dir === '') return () => { alive = false }
    void apiGet<{ ok?: boolean; chapters?: CoverChapterOptionLite[] }>(
      API + '/deliverables?project=' + encodeURIComponent(props.dir),
    ).then((j) => {
      if (alive && j.ok === true && Array.isArray(j.chapters)) setChapters(j.chapters)
    }).catch(() => { /* ignore */ })
    return () => { alive = false }
  }, [props.dir])

  const handleGenerateProjectCoverAiSlot = async (slot: { key: string; prompt: string; deps: string[] }): Promise<void> => {
    const key = slot.key.trim() || 'AI段落'
    setAiGeneratingKeys((prev) => (prev.includes(key) ? prev : [...prev, key]))
    try {
      const r = await requestEditorAiBlockGenerate({
        dialog: props.dir,
        blockName: key,
        prompt: slot.prompt.trim() || ('围绕「' + key + '」撰写项目封面正文'),
        deps: slot.deps,
        docContext: editMd,
      })
      if (r.ok && r.text != null) {
        setAiSlotValues((prev) => ({ ...prev, [key]: r.text! }))
        props.toast('✨ 已生成封面 AI段落「' + key + '」')
      } else {
        props.toast('AI 生成失败：' + (r.error ?? '未知错误'))
      }
    } finally {
      setAiGeneratingKeys((prev) => prev.filter((k) => k !== key))
    }
  }

  const loadSeq = useRef(0)
  const previewSeq = useRef(0)
  const lastPreviewedRef = useRef<{ md: string; source: string; id: string; renderMode: string }>({
    md: '',
    source: '',
    id: '',
    renderMode: 'values',
  })

  const matchedLibCover = covers.find((c) => (coverId !== '' && c.id === coverId) || (coverName !== '' && c.name === coverName)) ?? null
  const previewSource: 'project' | 'library' | 'preset' | 'none' = pulledLib ? 'library' : coverSource
  const dirty = !loading && loadErr === '' && (editMd !== origMd || pulledLib)

  const doPreview = async (
    snapMdOverride?: string,
    sourceOverride?: 'project' | 'library' | 'preset' | 'none',
    idOverride?: string,
    modeOverride?: 'values' | 'placeholder',
  ): Promise<void> => {
    const snapMd = snapMdOverride ?? editMd
    const snapSource = sourceOverride ?? previewSource
    const snapId = idOverride ?? coverId
    const snapMode = modeOverride ?? renderMode
    const my = ++previewSeq.current
    setPreviewBusy(true)
    setSaveErr('')
    try {
      const j = await apiPost<ProjectCoverResp>(API + '/cover/preview', {
        dialog: props.dir,
        md: snapMd,
        source: snapSource,
        id: snapId,
        type: coverName,
        renderMode: snapMode,
      })
      if (my !== previewSeq.current) return
      if (j.ok !== true) { setSaveErr(String(j.error ?? '预览失败')); return }
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(Array.isArray(j.warnings) ? j.warnings : [])
      lastPreviewedRef.current = { md: snapMd, source: snapSource, id: snapId, renderMode: snapMode }
    } catch (e: unknown) {
      if (my === previewSeq.current) setSaveErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === previewSeq.current) setPreviewBusy(false)
    }
  }

  const loadInitial = async (): Promise<void> => {
    const my = ++loadSeq.current
    previewSeq.current += 1
    setPreviewBusy(false)
    setLoading(true)
    setLoadErr('')
    setSaveErr('')
    setLines([])
    setWarnings([])
    setAiSlotValues({})
    setAiGeneratingKeys([])
    lastPreviewedRef.current = { md: '', source: '', id: '', renderMode: '' }
    try {
      const initType = (props.initialType ?? '').trim()
      const url = API + '/cover?dialog=' + encodeURIComponent(props.dir)
        + (initType !== '' ? '&type=' + encodeURIComponent(initType) : '')
      const j = await apiGet<ProjectCoverResp>(url)
      if (my !== loadSeq.current) return
      if (j.ok !== true) {
        setLoadErr(String(j.error ?? '读取项目封面失败'))
        return
      }
      const list = Array.isArray(j.covers) ? j.covers : []
      setCovers(list)
      props.onCoversChanged?.(list)
      const src = j.source ?? 'none'
      const cid = j.current?.id ?? ''
      const cname = j.current?.name ?? ''
      const nextMd = typeof j.md === 'string' ? j.md : ''
      setCoverSource(src)
      setOrigCoverSource(src)
      setCoverId(cid)
      setOrigCoverId(cid)
      setCoverName(cname)
      setOrigCoverName(cname)
      setEditMd(nextMd)
      setOrigMd(nextMd)
      setPulledLib(false)
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(Array.isArray(j.warnings) ? j.warnings : [])
      if (typeof j.currentVersion === 'number') setCurrentVersion(j.currentVersion)
      if (typeof j.versionCount === 'number') setVersionCount(j.versionCount)
      lastPreviewedRef.current = { md: nextMd, source: src, id: cid, renderMode: 'values' }
      setCoverEpoch((n) => n + 1)
    } catch (e: unknown) {
      if (my === loadSeq.current) setLoadErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === loadSeq.current) setLoading(false)
    }
  }

  useEffect(() => { void loadInitial() }, [props.dir, props.initialType])
  const projCoverLiveRef = useRef({ dirty: false, saving: false })
  projCoverLiveRef.current = { dirty, saving }
  useEffect(() => {
    if ((props.refreshSeq ?? 0) <= 0) return
    if (projCoverLiveRef.current.dirty || projCoverLiveRef.current.saving) return
    void loadInitial()
  }, [props.refreshSeq])
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMutated = (): void => {
      if (projCoverLiveRef.current.dirty || projCoverLiveRef.current.saving) return
      void loadInitial()
    }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
  }, [props.dir, props.initialType])

  // 加载项目表单目录（实值态渲染、+ 插入表单字段变量与动态表单表格）
  useEffect(() => {
    let alive = true
    const catUrl = API + '/cover/form-catalog?dialog=' + encodeURIComponent(props.dir)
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

  // 250ms 防抖刷新服务端实时预览（含变量与图片路径解析）
  useEffect(() => {
    if (loading || loadErr !== '') return
    const last = lastPreviewedRef.current
    if (last.md === editMd && last.source === previewSource && last.id === coverId && last.renderMode === renderMode) {
      return
    }
    const delay = last.renderMode !== renderMode ? 0 : 250
    const timer = setTimeout(() => { void doPreview() }, delay)
    return () => clearTimeout(timer)
  }, [editMd, loading, loadErr, previewSource, coverId, renderMode])

  useMobileBackHandler(saveLibOpen, () => {
    if (!saveLibBusy) setSaveLibOpen(false)
  }, '关闭存入模板库', MOBILE_BACK_PRIORITY.SUBMODAL)

  // 存入模板库小层打开时拦截 Esc 只关闭小层
  useEffect(() => {
    if (!saveLibOpen || typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (!saveLibBusy) setSaveLibOpen(false)
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [saveLibOpen, saveLibBusy])

  const doSave = async (): Promise<boolean> => {
    if (saving || loading || loadErr !== '') return false
    if (editMd.trim() === '') { setSaveErr('封面 MD 不能为空'); return false }
    previewSeq.current += 1
    setPreviewBusy(false)
    setSaving(true)
    setSaveErr('')
    try {
      const type = coverId !== '' ? coverId : (coverName !== '' ? coverName : String(props.initialType ?? ''))
      const j = await apiPost<ProjectCoverResp>(API + '/cover', {
        dialog: props.dir,
        type,
        md: editMd,
        outcome: pulledLib ? 'switch' : 'save',
      })
      if (j.ok !== true) { setSaveErr(String(j.error ?? '保存项目封面失败')); return false }
      const nextCovers = Array.isArray(j.covers) ? j.covers : covers
      setCovers(nextCovers)
      const savedId = j.current?.id ?? coverId
      const savedName = j.current?.name ?? coverName
      const savedMd = typeof j.md === 'string' ? j.md : editMd
      setCoverSource('project')
      setOrigCoverSource('project')
      setCoverId(savedId)
      setOrigCoverId(savedId)
      setCoverName(savedName)
      setOrigCoverName(savedName)
      setEditMd(savedMd)
      setOrigMd(savedMd)
      setPulledLib(false)
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(Array.isArray(j.warnings) ? j.warnings : [])
      if (typeof j.currentVersion === 'number') setCurrentVersion(j.currentVersion)
      if (typeof j.versionCount === 'number') setVersionCount(j.versionCount)
      lastPreviewedRef.current = { md: savedMd, source: 'project', id: savedId, renderMode }
      setCoverEpoch((n) => n + 1)
      if (renderMode === 'placeholder') {
        void doPreview(savedMd, 'project', savedId, 'placeholder')
      }
      props.onCoversChanged?.(nextCovers)
      props.onSaved?.({ id: savedId, name: savedName, covers: nextCovers })
      props.toast('封面已保存到本项目' + (savedName !== '' ? '（' + savedName + '）' : ''))
      return true
    } catch (e: unknown) {
      setSaveErr(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setSaving(false)
    }
  }

  const loadFromLibraryCover = async (libCover: CoverEntryView, toastMsg: string): Promise<void> => {
    if (pullBusy || saving) return
    previewSeq.current += 1
    setPreviewBusy(false)
    setPullBusy(true)
    setSaveErr('')
    setLines([])
    setWarnings([])
    setAiSlotValues({})
    setAiGeneratingKeys([])
    lastPreviewedRef.current = { md: '', source: '', id: '', renderMode: '' }
    try {
      const j = await apiGet<ProjectCoverResp>(API + '/cover?id=' + encodeURIComponent(libCover.id))
      if (j.ok !== true) { setSaveErr(String(j.error ?? '拉取封面模板失败')); return }
      if (Array.isArray(j.covers)) {
        setCovers(j.covers)
        props.onCoversChanged?.(j.covers)
      }
      const nextMd = typeof j.md === 'string' ? j.md : ''
      const nextName = j.current?.name ?? j.name ?? libCover.name
      setCoverId(libCover.id)
      setCoverName(nextName)
      setEditMd(nextMd)
      setPulledLib(true)
      setPickerOpen(false)
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(Array.isArray(j.warnings) ? j.warnings : [])
      lastPreviewedRef.current = { md: '', source: '', id: '', renderMode: '' }
      setCoverEpoch((n) => n + 1)
      void doPreview(nextMd, 'library', libCover.id, renderMode)
      props.toast(toastMsg)
    } catch (e: unknown) {
      setSaveErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPullBusy(false)
    }
  }

  const doImportDocx = async (): Promise<void> => {
    const file = importFile
    if (file == null) { setImportErr('先选一个 .docx 文件'); return }
    previewSeq.current += 1
    setPreviewBusy(false)
    setImportBusy(true)
    setImportErr('')
    setImportWarnings([])
    try {
      const data = await fileDataUrl(file)
      if (data === '') { setImportErr('读不到 ' + file.name + '（浏览器没给内容），换一份再试'); return }
      setLines([])
      setWarnings([])
      setAiSlotValues({})
      setAiGeneratingKeys([])
      lastPreviewedRef.current = { md: '', source: '', id: '', renderMode: '' }
      const name = importName.trim() !== '' ? importName.trim() : file.name.replace(/\.docx$/i, '')
      const j = await apiPost<ProjectCoverResp>(API + '/cover/import', {
        dialog: props.dir,
        name,
        filename: file.name,
        data,
      })
      if (j.ok !== true) {
        setImportWarnings(Array.isArray(j.warnings) ? j.warnings : [])
        setImportErr(String(j.error ?? '导入失败'))
        return
      }
      const nextCovers = Array.isArray(j.covers) ? j.covers : covers
      const importedId = j.id ?? ''
      const importedName = j.name ?? name
      const importedMd = j.md ?? ''
      const warns = Array.isArray(j.warnings) ? j.warnings : []
      setCovers(nextCovers)
      props.onCoversChanged?.(nextCovers)
      setCoverId(importedId)
      setCoverName(importedName)
      setEditMd(importedMd)
      setPulledLib(true)
      setLines(Array.isArray(j.lines) ? j.lines : [])
      setWarnings(warns)
      setPickerOpen(false)
      setImportName('')
      setImportFile(null)
      setImportWarnings([])
      lastPreviewedRef.current = { md: importedMd, source: 'library', id: importedId, renderMode: 'values' }
      setCoverEpoch((n) => n + 1)
      if (renderMode === 'placeholder') {
        void doPreview(importedMd, 'library', importedId, 'placeholder')
      }
      props.toast('已导入封面「' + importedName + '」，确认后点击「保存到本项目」应用到本项目')
    } catch (e: unknown) {
      setImportErr(e instanceof Error ? e.message : String(e))
    } finally {
      setImportBusy(false)
    }
  }

  const openSaveToLibrary = (): void => {
    setSaveLibErr('')
    if (matchedLibCover != null) {
      setSaveLibMode('overwrite')
      setSaveLibName(matchedLibCover.name)
    } else {
      setSaveLibMode('new')
      setSaveLibName(coverName !== '' ? coverName : '项目封面模板')
    }
    setSaveLibOpen(true)
  }

  const doSaveToLibrary = async (): Promise<void> => {
    if (saveLibBusy) return
    const cleanName = saveLibName.trim()
    if (cleanName === '') { setSaveLibErr('请输入封面模板名称'); return }
    if (cleanName.length > 60) { setSaveLibErr('封面名称最长 60 个字'); return }
    if (editMd.trim() === '') { setSaveLibErr('当前封面内容为空，无法存入模板库'); return }
    setSaveLibBusy(true)
    setSaveLibErr('')
    try {
      const useOverwrite = saveLibMode === 'overwrite' && matchedLibCover != null
      const j = await apiPost<ProjectCoverResp>(API + '/cover/save-from-project', {
        dialog: props.dir,
        name: cleanName,
        md: editMd,
        ...(useOverwrite ? { overwriteId: matchedLibCover.id } : {}),
      })
      if (j.ok !== true || j.cover == null) {
        setSaveLibErr(String(j.error ?? '存入封面管理失败'))
        return
      }
      const nextCovers = Array.isArray(j.covers) ? j.covers : covers
      setCovers(nextCovers)
      props.onCoversChanged?.(nextCovers)
      if (useOverwrite || coverId === '') {
        setCoverId(j.cover.id)
        setCoverName(j.cover.name)
      }
      const assetCnt = Array.isArray(j.copiedAssets) ? j.copiedAssets.length : 0
      const assetHint = assetCnt > 0 ? '（已同步 ' + String(assetCnt) + ' 张图片资产）' : ''
      setSaveLibOpen(false)
      props.toast((j.overwritten === true ? '已覆盖更新封面管理模板「' : '已存入封面管理新模板「') + j.cover.name + '」' + assetHint)
    } catch (e: unknown) {
      setSaveLibErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSaveLibBusy(false)
    }
  }

  const sourceBadgeText = coverSource === 'project' && !pulledLib
    ? '项目副本'
    : (coverSource === 'library' || pulledLib
      ? '来自封面管理'
      : (coverSource === 'preset' ? '老预设' : '未配置'))
  const sourceBadgeTone: 'default' | 'ok' | 'warn' = coverSource === 'project' && !pulledLib
    ? 'ok'
    : (coverSource === 'library' || pulledLib ? 'warn' : 'default')

  const cardSub = matchedLibCover != null
    ? (matchedLibCover.name.trim() === (coverName || '').trim()
      ? (coverSource === 'project' && !pulledLib ? '已关联封面库模板' : '保存后将写入本项目副本')
      : ('关联模板：' + matchedLibCover.name))
    : (coverSource === 'project' ? '本项目独立副本' : '尚未关联封面库模板')

  const workbenchItems: TemplateDocItem[] = loading
    ? []
    : [{
      id: PROJECT_COVER_ITEM_ID,
      name: coverName !== '' ? coverName : '当前项目封面',
      sub: cardSub,
      badge: sourceBadgeText,
      badgeTone: sourceBadgeTone,
    }]

  const renderPickerPanel = (): unknown => h('div', {
    style: {
      maxWidth: '720px',
      width: '100%',
      margin: '16px auto',
      background: 'var(--sw-modal-card, #ffffff)',
      border: '1px solid var(--sw-hairline, #e2e8f0)',
      borderRadius: '10px',
      padding: '20px 22px',
      display: 'flex',
      flexDirection: 'column',
      gap: '16px',
      boxShadow: '0 2px 10px rgba(15,23,42,.04)',
    },
  },
    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' } },
      h('div', null,
        h('div', { style: { fontSize: '15px', fontWeight: 700, color: 'var(--sw-ink, #0f172a)' } }, '选用 / 切换封面模板'),
        h('div', { className: 'sw-dim', style: { fontSize: '12px', marginTop: '2px' } },
          '从全局封面管理一键预览切换，或直接导入新的 Word（.docx）封面。确认后点右上角「保存到本项目」才会覆盖本项目副本。'),
      ),
      h('button', { type: 'button', className: 'sw-btn', onClick: () => setPickerOpen(false) }, '返回编辑'),
    ),
    h('div', { className: 'sw-nlm-vseg', role: 'tablist', style: { alignSelf: 'flex-start' } },
      h('button', {
        type: 'button',
        className: pickerTab === 'library' ? 'on' : undefined,
        onClick: () => setPickerTab('library'),
      }, '全局封面管理（' + String(covers.length) + '）'),
      h('button', {
        type: 'button',
        className: pickerTab === 'import' ? 'on' : undefined,
        onClick: () => { setPickerTab('import'); setImportErr(''); setImportWarnings([]) },
      }, '导入 Word (.docx) 封面'),
    ),
    pickerTab === 'library'
      ? (covers.length === 0
        ? h('div', { className: 'sw-nlm-empty', style: { padding: '24px 12px', textAlign: 'center' } },
          '封面管理中暂无模板，可切换到「导入 Word (.docx) 封面」直接导入。')
        : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '380px', overflow: 'auto' } },
          ...covers.map((tpl) => {
            const isCur = matchedLibCover?.id === tpl.id
            return h('div', {
              key: tpl.id,
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '10px 12px',
                borderRadius: '8px',
                border: isCur ? '1.5px solid var(--sw-btn-on-bd, #2563eb)' : '1px solid var(--sw-hairline, #e2e8f0)',
                background: isCur ? 'var(--sw-btn-on-bg, #eff6ff)' : 'var(--sw-modal-side, #ffffff)',
              },
            },
              h('div', { style: { flex: 1, minWidth: 0 } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                  h('span', { style: { fontSize: '13.5px', fontWeight: 600, color: 'var(--sw-ink, #0f172a)' } }, tpl.name),
                  isCur ? h('span', { className: 'sw-badge sw-badge-ok', style: { fontSize: '11px' } }, '当前关联') : null,
                ),
                h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '2px' } },
                  (tpl.sourceName != null && tpl.sourceName !== '' ? tpl.sourceName : '自定义模板')
                  + (tpl.lineCount != null ? ' · ' + String(tpl.lineCount) + ' 块' : '')),
              ),
              h('button', {
                type: 'button',
                className: isCur ? 'sw-btn' : 'sw-btn pri',
                disabled: pullBusy || saving,
                onClick: () => {
                  void loadFromLibraryCover(
                    tpl,
                    '已切换预览模板「' + tpl.name + '」，确认后点击「保存到本项目」应用到本项目',
                  )
                },
              }, pullBusy ? '载入中…' : (isCur ? '重新拉取' : '预览并选用')),
            )
          }),
        ))
      : h('div', { className: 'sw-covimport' },
        h('div', { className: 'sw-form-hint', style: { margin: 0 } },
          '导入 Word 封面（.docx）将先存入全局封面管理并载入本工作台预览；确认后点击「保存到本项目」即可写入本项目。'),
        h('div', { className: 'sw-covimport-row' },
          h('input', {
            className: 'sw-input',
            placeholder: '封面名称（如：示例科技封面）',
            value: importName,
            onInput: (e: { target: { value: string } }) => setImportName(e.target.value),
          }),
          h('label', { className: 'sw-btn' },
            importFile == null ? '选择 .docx' : importFile.name,
            h('input', {
              type: 'file',
              accept: '.docx',
              style: { display: 'none' },
              disabled: importBusy,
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
            disabled: importBusy || importFile == null,
            onClick: () => { void doImportDocx() },
          }, importBusy ? '导入中…' : '导入并预览'),
        ),
        importErr === '' ? null : h('div', { className: 'sw-ferr', role: 'alert' }, importErr),
        importWarnings.length === 0
          ? null
          : h('div', { className: 'sw-covwarn' }, ...importWarnings.slice(0, 6).map((w, i) => h('div', { key: i }, '· ' + w))),
      ),
  )

  const renderSaveToLibraryDialog = (): unknown => {
    if (!saveLibOpen) return null
    return h('div', {
      className: 'sw-vnote-mask',
      style: { zIndex: 1200 },
      onClick: (e: { target: unknown; currentTarget: unknown; stopPropagation?: () => void }) => {
        e.stopPropagation?.()
        if (e.target === e.currentTarget && !saveLibBusy) setSaveLibOpen(false)
      },
    },
      h('div', {
        className: 'sw-vnote-box',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '存入全局封面管理',
        style: { maxWidth: '460px', width: 'min(92vw, 460px)' },
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        h('div', { className: 'sw-vnote-hd' },
          h('div', { className: 'sw-vnote-hd-main' },
            h('div', { className: 'sw-vnote-title' }, '存入全局封面管理'),
            h('div', { className: 'sw-vnote-sub' }, '保留模板变量并自动同步封面图片资产到全局封面库，供所有项目复用。'),
          ),
          h('button', {
            type: 'button',
            className: 'sw-x',
            disabled: saveLibBusy,
            'aria-label': '关闭',
            onClick: () => setSaveLibOpen(false),
          }, '×'),
        ),
        h('div', { className: 'sw-vnote-bd', style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
          matchedLibCover != null
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              h('label', {
                style: {
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '8px',
                  padding: '9px 11px',
                  borderRadius: '8px',
                  cursor: 'pointer',
                  border: saveLibMode === 'overwrite' ? '1.5px solid var(--sw-btn-on-bd, #2563eb)' : '1px solid var(--sw-hairline, #e2e8f0)',
                  background: saveLibMode === 'overwrite' ? 'var(--sw-btn-on-bg, #eff6ff)' : 'var(--sw-modal-side, #ffffff)',
                },
              },
                h('input', {
                  type: 'radio',
                  name: 'cov-savelib-mode',
                  checked: saveLibMode === 'overwrite',
                  disabled: saveLibBusy,
                  onChange: () => {
                    setSaveLibMode('overwrite')
                    setSaveLibName(matchedLibCover.name)
                    setSaveLibErr('')
                  },
                }),
                h('div', null,
                  h('div', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--sw-ink, #0f172a)' } },
                    '覆盖更新原封面模板（' + matchedLibCover.name + '）'),
                  h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '2px' } },
                    '保留原模板 ID，更新排版与图片资产，不影响其他项目已保存的副本。'),
                ),
              ),
              h('label', {
                style: {
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '8px',
                  padding: '9px 11px',
                  borderRadius: '8px',
                  cursor: 'pointer',
                  border: saveLibMode === 'new' ? '1.5px solid var(--sw-btn-on-bd, #2563eb)' : '1px solid var(--sw-hairline, #e2e8f0)',
                  background: saveLibMode === 'new' ? 'var(--sw-btn-on-bg, #eff6ff)' : 'var(--sw-modal-side, #ffffff)',
                },
              },
                h('input', {
                  type: 'radio',
                  name: 'cov-savelib-mode',
                  checked: saveLibMode === 'new',
                  disabled: saveLibBusy,
                  onChange: () => {
                    setSaveLibMode('new')
                    if (saveLibName.trim() === '' || saveLibName.trim() === matchedLibCover.name) {
                      setSaveLibName(matchedLibCover.name + '（定制）')
                    }
                    setSaveLibErr('')
                  },
                }),
                h('div', null,
                  h('div', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--sw-ink, #0f172a)' } }, '另存为新封面模板'),
                  h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '2px' } },
                    '在封面管理中新建一份独立模板，原模板保持不变。'),
                ),
              ),
            )
            : null,
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
            h('label', { style: { fontSize: '12px', fontWeight: 600, color: 'var(--sw-ink, #334155)' } }, '封面模板名称 *'),
            h('input', {
              className: 'sw-input',
              maxLength: 60,
              value: saveLibName,
              disabled: saveLibBusy,
              placeholder: '输入封面名称（最多 60 字）',
              onInput: (e: { target: { value: string } }) => {
                setSaveLibName(e.target.value)
                if (saveLibErr !== '') setSaveLibErr('')
              },
              onKeyDown: (e: KeyboardEvent) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void doSaveToLibrary()
                }
              },
            }),
          ),
          saveLibErr !== '' ? h('div', { className: 'sw-ferr', role: 'alert' }, saveLibErr) : null,
        ),
        h('div', { className: 'sw-vnote-ft' },
          h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: saveLibBusy,
            onClick: () => setSaveLibOpen(false),
          }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: saveLibBusy || saveLibName.trim() === '' || editMd.trim() === '',
            onClick: () => { void doSaveToLibrary() },
          }, saveLibBusy ? '存入中…' : '确认存入模板库'),
        ),
      ),
    )
  }

  return h('div', { style: { display: 'contents' } },
    h(TemplateDocWorkbench, {
      title: '项目封面',
      entityLabel: '项目封面',
      allowMaximize: true,
      projectDir: props.dir,
      uploadId: 'cover',
      canvasKey: previewSource + ':' + coverId + ':' + String(coverEpoch),
      onClose: props.onClose,
      onToast: props.toast,
      items: workbenchItems,
      selectedId: loading ? '' : PROJECT_COVER_ITEM_ID,
      listLoading: loading,
      listError: loadErr,
      onRetryList: () => { void loadInitial() },
      onSelect: () => { setPickerOpen(false) },
      primaryActionLabel: '+ 选用封面',
      primaryActionTitle: '从全局封面管理切换模板，或导入新的 Word（.docx）封面',
      primaryActionDisabled: saving || pullBusy,
      onPrimaryAction: () => {
        setPickerOpen((v) => !v)
        setImportErr('')
        setImportWarnings([])
      },
      primaryActionItems: [
        {
          key: 'from-library',
          label: '从全局封面库选用',
          desc: '一键预览并切换全局封面管理中的模板',
          disabled: saving || pullBusy,
          onSelect: () => {
            setPickerTab('library')
            setPickerOpen(true)
            setImportErr('')
            setImportWarnings([])
          },
        },
        {
          key: 'import-docx',
          label: '导入 Word 封面 (.docx)',
          desc: '导入 .docx 封面并载入本项目工作台预览',
          disabled: saving || pullBusy,
          onSelect: () => {
            setPickerTab('import')
            setPickerOpen(true)
            setImportErr('')
            setImportWarnings([])
          },
        },
      ],
      activeDisplayName: coverName !== '' ? coverName : '当前项目封面',
      onSaveToLibrary: () => openSaveToLibrary(),
      saveToLibraryBusy: saveLibBusy,
      saveToLibraryTitle: '将当前项目封面（含图片与变量占位符）回传存入全局封面管理',
      renderItemMenuItems: (_item, closeMenu) => (matchedLibCover != null
        ? h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-split-more-item',
          disabled: saving || pullBusy,
          title: '从封面管理拉取最新模板「' + matchedLibCover.name + '」到编辑区（确认后再点「保存到本项目」覆盖本项目副本）',
          onClick: () => {
            closeMenu()
            void loadFromLibraryCover(
              matchedLibCover,
              '已从封面管理拉取最新模板「' + matchedLibCover.name + '」，确认后点击「保存到本项目」覆盖本项目副本',
            )
          },
        }, pullBusy ? '拉取中…' : '拉取最新模板')
        : null),
      emptyListText: '当前项目尚未配置封面',
      emptyCanvasText: '点击左侧「+ 选用封面」选用封面或导入 Word 封面',
      md: editMd,
      onMdChange: setEditMd,
      dirty,
      saving,
      saveDisabled: editMd.trim() === '' || loading || loadErr !== '',
      saveLabel: '保存到本项目',
      headerBeforeSaveSlot: props.onOpenVersions == null
        ? null
        : h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: loading || saving,
          title: currentVersion > 0 && versionCount > 0
            ? ('打开版本管理查看文档封面历史（当前 v' + String(currentVersion) + ' · 共 ' + String(versionCount) + ' 版）')
            : '打开版本管理查看文档封面历史、对比与回滚',
          onClick: () => props.onOpenVersions?.(),
        }, '版本管理'),
      onSave: () => doSave(),
      onDiscard: () => {
        previewSeq.current += 1
        setPreviewBusy(false)
        setLines([])
        setWarnings([])
        setAiSlotValues({})
        setAiGeneratingKeys([])
        setEditMd(origMd)
        setCoverId(origCoverId)
        setCoverName(origCoverName)
        setCoverSource(origCoverSource)
        setPulledLib(false)
        lastPreviewedRef.current = { md: '', source: '', id: '', renderMode: '' }
        setCoverEpoch((n) => n + 1)
      },
      saveError: saveErr,
      detailLoading: loading,
      detailError: loadErr,
      onRetryDetail: () => { void loadInitial() },
      warnings,
      rawPlaceholder: '【封面大标题】{{project.name}}\n【封面副标题】可行性研究报告暨初步设计方案\n【封面空行】\n【封内正文】建设单位：{{project.owner}}\n【封内正文】{{doc.date}}',
      defaultFitMode: 'page',
      previewLines: lines,
      previewBusy,
      onRequestPreview: (md) => {
        const last = lastPreviewedRef.current
        if (last.md !== md || last.source !== previewSource || last.id !== coverId || last.renderMode !== renderMode) {
          void doPreview(md)
        }
      },
      format: null,
      formCatalog,
      chapters,
      enableAiBlock: true,
      aiSlotValues,
      aiGeneratingKeys,
      onRegenerateAiSlot: (slot) => { void handleGenerateProjectCoverAiSlot(slot) },
      onUpdateAiSlotValue: (key, val) => setAiSlotValues((prev) => ({ ...prev, [key]: val })),
      renderMode,
      onRenderModeChange: setRenderMode,
      helpTitle: '项目封面说明',
      helpItems: [
        { label: '当前来源', value: sourceBadgeText },
        ...(matchedLibCover != null ? [{ label: '关联模板', value: matchedLibCover.name }] : []),
        '「保存到本项目」仅写入本项目 _源/封面.md 副本（合稿时优先使用），不会改动全局封面管理模板。',
        '如需将本项目打磨好的封面复用至其他项目，可点击左侧卡片中的「存入模板库」覆盖原模板或另存为新模板（图片与变量一并同步）。',
        '若全局封面管理更新了模板，可点击「拉取最新模板」或「选用 / 切换封面模板」载入预览，确认后再保存覆盖本项目副本。',
      ],
      overlayPanel: pickerOpen ? renderPickerPanel() : null,
      replaceCanvasWithOverlay: pickerOpen,
      onCloseOverlay: pickerOpen
        ? () => {
          if (!importBusy) {
            setPickerOpen(false)
            setImportErr('')
            setImportWarnings([])
          }
        }
        : undefined,
    }),
    renderSaveToLibraryDialog(),
  )
}
