/**
 * 场景包 & 项目交接包 `.zip` 导入导出弹窗（M6 / Phase 4 · 需求 #1）：
 *  - 场景包导出/导入：dry-run 红字差异对比（复用 redline.ts）+ 每冲突节点三选一（保留本地 / 覆盖 / 另存新节点并重写引用）；
 *  - 项目交接包导出/导入：全量打包项目目录 + 依赖场景快照，导入后自动注册场景并可立即打开。
 */
import { createElement as h, useEffect, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { compareTexts } from './redline.js'
import { InfoHelpButton, Sheet, fileDataUrl } from './ui-shared.js'

type ConflictStrategy = 'keep' | 'overwrite' | 'rename'
type ConflictKind = 'same-key' | 'same-id-diff-key'
type DiffTabId = 'prompt' | 'config' | 'template'

interface DryRunConfigChange {
  field: string
  label: string
  local: string
  incoming: string
}

interface DryRunNodeItem {
  key: string
  relPath: string
  id?: string
  title?: string
  status: 'new' | 'identical' | 'conflict'
  conflictKind?: ConflictKind
  localKey?: string
  changedFields?: string[]
  tagsOnly?: boolean
  configChanges?: DryRunConfigChange[]
  promptLocal?: string
  promptIncoming?: string
  templateLocal?: string
  templateIncoming?: string
  localContent?: string
  incomingContent: string
}

function conflictNodeDisplayName(n: DryRunNodeItem): string {
  if (typeof n.title === 'string' && n.title.trim() !== '') return n.title.trim()
  const parts = n.key.split('/')
  return parts[parts.length - 1] || n.key
}

interface DryRunSkillItem {
  name: string
  title?: string
  fileCount: number
  inDataRoot: boolean
  inHost: boolean
}

interface DryRunResponse {
  ok?: boolean
  error?: string
  manifest?: { scenarioId: string; scenarioName: string; nodeKeys: string[] }
  targetScenarioId?: string
  scenarioExists?: boolean
  suggestedScenarioId?: string
  suggestedScenarioName?: string
  nodes?: DryRunNodeItem[]
  newCount?: number
  identicalCount?: number
  conflictCount?: number
  skills?: DryRunSkillItem[]
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function parseDownloadFilename(contentDisposition: string | null, fallback: string): string {
  if (contentDisposition != null && contentDisposition !== '') {
    const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(contentDisposition)
    if (utf8Match != null) {
      try { return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, '')) } catch { /* fallback */ }
    }
    const plainMatch = /filename\s*=\s*"?([^";]+)"?/i.exec(contentDisposition)
    if (plainMatch != null && plainMatch[1].trim() !== '') {
      return plainMatch[1].trim()
    }
  }
  return fallback
}

interface TemplateAssetItemLite {
  id: string
  name: string
  builtin?: boolean
}

type TransferTab = 'scenario' | 'project' | 'templates'
type TemplateAssetKind = 'format' | 'cover' | 'deliverable'

export function TransferModal(props: {
  onClose: () => void
  toast: (s: string) => void
  scenarios?: Array<{ id?: string; dir: string; name: string }>
  projects?: Array<{ dir: string; name: string }>
  projectDir?: string
  projectName?: string
  onImportedScenario?: () => void
  onImportedProject?: (dir: string, name: string) => void
  defaultTab?: TransferTab
}): unknown {
  const [tab, setTab] = useState<TransferTab>(props.defaultTab ?? (props.projectDir ? 'project' : 'scenario'))
  const [exportScId, setExportScId] = useState(props.scenarios?.[0]?.dir ?? '')
  const [exportProjDir, setExportProjDir] = useState(props.projectDir ?? props.projects?.[0]?.dir ?? '')
  const [exporting, setExporting] = useState<'' | 'scenario' | 'project' | TemplateAssetKind>('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  // 模板资产库列表与选择态
  const [fmtItems, setFmtItems] = useState<TemplateAssetItemLite[]>([])
  const [coverItems, setCoverItems] = useState<TemplateAssetItemLite[]>([])
  const [delivItems, setDelivItems] = useState<TemplateAssetItemLite[]>([])
  const [selFmtId, setSelFmtId] = useState('')
  const [selCoverId, setSelCoverId] = useState('')
  const [selDelivId, setSelDelivId] = useState('')
  const [importingKind, setImportingKind] = useState<'' | TemplateAssetKind>('')

  const loadTemplateLibraries = async (): Promise<void> => {
    try {
      const [fRes, cRes, dRes] = await Promise.all([
        apiGet<{ ok?: boolean; items?: TemplateAssetItemLite[] }>(API + '/formats').catch(() => ({})),
        apiGet<{ ok?: boolean; covers?: TemplateAssetItemLite[] }>(API + '/cover').catch(() => ({})),
        apiGet<{ ok?: boolean; items?: TemplateAssetItemLite[] }>(API + '/deliverable-templates').catch(() => ({})),
      ])
      if (Array.isArray((fRes as { items?: TemplateAssetItemLite[] }).items)) {
        setFmtItems((fRes as { items: TemplateAssetItemLite[] }).items)
      }
      if (Array.isArray((cRes as { covers?: TemplateAssetItemLite[] }).covers)) {
        setCoverItems((cRes as { covers: TemplateAssetItemLite[] }).covers)
      }
      if (Array.isArray((dRes as { items?: TemplateAssetItemLite[] }).items)) {
        setDelivItems((dRes as { items: TemplateAssetItemLite[] }).items)
      }
    } catch { /* ignore */ }
  }

  useEffect(() => {
    if (tab === 'templates') void loadTemplateLibraries()
  }, [tab])

  const doImportTemplateAsset = async (kind: TemplateAssetKind, file: File | null): Promise<void> => {
    if (file == null || importingKind !== '') return
    setImportingKind(kind)
    setErr('')
    const labelMap: Record<TemplateAssetKind, string> = {
      format: '样式模板',
      cover: '封面',
      deliverable: '配套材料模板',
    }
    try {
      const res = await fetch(API + '/transfer/' + kind + '/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: file,
      })
      const txt = await res.text()
      let j: {
        ok?: boolean
        error?: string
        imported?: Array<{ id: string; name: string; action: string }>
        skipped?: Array<{ id: string; name: string; reason: string }>
      } = {}
      try { j = JSON.parse(txt) as typeof j } catch { /* ignore */ }
      if (!res.ok || j.ok !== true) {
        setErr(String(j.error || txt.trim().slice(0, 200) || (`导入${labelMap[kind]}失败（HTTP ${res.status}）`)))
        return
      }
      const imported = Array.isArray(j.imported) ? j.imported : []
      const names = imported.map((x) => x.name).filter((s) => s !== '')
      if (names.length > 0) {
        props.toast(`已导入${labelMap[kind]}（${names.length} 份）：` + names.join('、'))
      } else {
        props.toast(`${labelMap[kind]}包解析完成，但未包含可导入条目`)
      }
      await loadTemplateLibraries()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setImportingKind('')
    }
  }

  const downloadZipFromUrl = async (url: string, fallbackName: string, kind: 'scenario' | 'project' | TemplateAssetKind): Promise<void> => {
    if (exporting !== '') return
    setExporting(kind)
    setErr('')
    try {
      const res = await fetch(url)
      if (!res.ok) {
        let msg = '导出失败（HTTP ' + String(res.status) + '）'
        try {
          const ct = res.headers.get('content-type') ?? ''
          if (ct.includes('application/json')) {
            const j = (await res.json()) as { error?: string }
            if (typeof j.error === 'string' && j.error.trim() !== '') msg = j.error.trim()
          } else {
            const txt = (await res.text()).trim()
            if (txt !== '') msg = txt.slice(0, 200)
          }
        } catch { /* ignore */ }
        setErr(msg)
        return
      }
      const blob = await res.blob()
      const fileName = parseDownloadFilename(res.headers.get('content-disposition'), fallbackName)
      const objUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = objUrl
      a.download = fileName
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(objUrl), 1000)
      props.toast('已开始下载：' + fileName)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setExporting('')
    }
  }

  // 场景导入 dry-run 状态
  const [scZipB64, setScZipB64] = useState('')
  const [scZipName, setScZipName] = useState('')
  const [scTargetId, setScTargetId] = useState('')
  const [scTargetName, setScTargetName] = useState('')
  const [scImportMode, setScImportMode] = useState<'new' | 'overwrite'>('new')
  const [dryRun, setDryRun] = useState<DryRunResponse | null>(null)
  const [resolutions, setResolutions] = useState<Record<string, ConflictStrategy>>({})
  const [renameTag, setRenameTag] = useState('')
  const [inspectKey, setInspectKey] = useState('')
  const [diffTab, setDiffTab] = useState<DiffTabId>('prompt')
  const [syncSkillsToHost, setSyncSkillsToHost] = useState(false)
  const [overwriteSkills, setOverwriteSkills] = useState(false)

  // 项目导入导出状态
  const [includeDeliverables, setIncludeDeliverables] = useState(true)
  const [includeHistory, setIncludeHistory] = useState(false)
  const [projZipFile, setProjZipFile] = useState<File | null>(null)
  const [projTargetName, setProjTargetName] = useState('')
  const [projOverwriteSkills, setProjOverwriteSkills] = useState(false)

  const handlePickScenarioZip = async (file: File | null): Promise<void> => {
    if (file == null) return
    setErr('')
    setBusy(true)
    setDryRun(null)
    try {
      const b64 = await fileDataUrl(file)
      if (b64 === '') {
        setScZipB64('')
        setScZipName('')
        setErr('读取文件失败，请确认文件未损坏或过大')
        return
      }
      setScZipB64(b64)
      setScZipName(file.name)
      const j = await apiPost<DryRunResponse>(API + '/transfer/scenario/dry-run', { dataBase64: b64 })
      if (j.ok !== true) {
        setErr(String(j.error ?? '场景包预演失败'))
        return
      }
      setDryRun(j)
      setScImportMode('new')
      if (j.scenarioExists === true) {
        setScTargetId(j.suggestedScenarioId || j.targetScenarioId || '')
        setScTargetName(j.suggestedScenarioName || '')
      } else {
        setScTargetId(j.targetScenarioId ?? '')
        setScTargetName(j.manifest?.scenarioName ?? '')
      }
      setSyncSkillsToHost(true)
      setOverwriteSkills(false)
      const initRes: Record<string, ConflictStrategy> = {}
      const conflicts = (j.nodes ?? []).filter((n) => n.status === 'conflict')
      for (const c of conflicts) initRes[c.key] = 'keep'
      setResolutions(initRes)
      const defScLabel = String(j.manifest?.scenarioName || j.targetScenarioId || '').trim()
      setRenameTag(defScLabel !== '' ? ('导入:' + defScLabel).slice(0, 20) : '')
      setInspectKey(conflicts[0]?.key ?? '')
      setDiffTab('prompt')
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const doApplyScenarioImport = async (): Promise<void> => {
    if (scZipB64 === '' || busy) return
    setBusy(true)
    setErr('')
    try {
      const isOverwriteExisting = dryRun?.scenarioExists === true && scImportMode === 'overwrite'
      const submitId = isOverwriteExisting
        ? (dryRun?.manifest?.scenarioId || dryRun?.targetScenarioId || scTargetId.trim() || undefined)
        : (scTargetId.trim() || undefined)
      const submitName = isOverwriteExisting
        ? undefined
        : (scTargetName.trim() || undefined)
      const j = await apiPost<{
        ok?: boolean
        error?: string
        scenarioId?: string
        scenarioName?: string
        writtenNodes?: string[]
        renamedNodes?: Record<string, string>
        rewrittenRefs?: number
        writtenSkills?: string[]
        registeredSkills?: string[]
        skippedSkills?: string[]
      }>(API + '/transfer/scenario/import', {
        dataBase64: scZipB64,
        scenarioId: submitId,
        scenarioName: submitName,
        resolutions,
        renameTag: renameTag.trim(),
        syncSkillsToHost,
        overwriteSkills,
      })
      if (j.ok !== true) {
        setErr(String(j.error ?? '导入场景包失败'))
        return
      }
      const renamedCnt = Object.keys(j.renamedNodes ?? {}).length
      const registeredCnt = j.registeredSkills?.length ?? 0
      const writtenSkillCnt = j.writtenSkills?.length ?? 0
      const skillNote = registeredCnt > 0
        ? '，同步注册 ' + String(registeredCnt) + ' 个技能'
        : (writtenSkillCnt > 0 ? '，写入 ' + String(writtenSkillCnt) + ' 个技能' : '')
      props.toast(
        '已导入场景「' + String(j.scenarioName || j.scenarioId || '') + '」（写入 '
        + String(j.writtenNodes?.length ?? 0) + ' 个节点'
        + (renamedCnt > 0 ? '，另存并重写引用 ' + String(renamedCnt) + ' 处' : '')
        + skillNote + '）',
      )
      setDryRun(null)
      setScZipB64('')
      setScZipName('')
      setScTargetId('')
      setScTargetName('')
      setScImportMode('new')
      setRenameTag('')
      props.onImportedScenario?.()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handlePickProjectZip = (file: File | null): void => {
    if (file == null) return
    setErr('')
    setProjZipFile(file)
    if (projTargetName.trim() === '') {
      setProjTargetName(file.name.replace(/\.project\.zip$/i, '').replace(/\.zip$/i, ''))
    }
  }

  const doImportProject = async (): Promise<void> => {
    if (projZipFile == null || busy) return
    setBusy(true)
    setErr('')
    try {
      const res = await fetch(
        API + '/transfer/project/import?projectName=' + encodeURIComponent(projTargetName.trim())
          + (projOverwriteSkills ? '&overwriteSkills=1' : ''),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/zip' },
          body: projZipFile,
        },
      )
      const txt = await res.text()
      let j: {
        ok?: boolean
        error?: string
        projectDir?: string
        projectName?: string
        scenarioImported?: boolean
        installedSkills?: string[]
        missingSkills?: string[]
      } = {}
      try {
        j = JSON.parse(txt) as typeof j
      } catch { /* ignore non-JSON body */ }
      if (!res.ok || j.ok !== true || !j.projectDir) {
        setErr(String(j.error || txt.trim().slice(0, 200) || ('导入项目交接包失败（HTTP ' + String(res.status) + '）')))
        return
      }
      const installed = Array.isArray(j.installedSkills) ? j.installedSkills : []
      const missing = Array.isArray(j.missingSkills) ? j.missingSkills : []
      const notes: string[] = []
      if (installed.length > 0) {
        notes.push((projOverwriteSkills ? '已同步/覆盖技能：' : '已补齐缺失技能：') + installed.join('、'))
      }
      if (missing.length > 0) notes.push('本机仍缺技能：' + missing.join('、'))
      props.toast('已导入项目「' + String(j.projectName ?? '') + '」' + (notes.length > 0 ? '（' + notes.join('；') + '）' : '（未改动本机全局库）'))
      props.onImportedProject?.(j.projectDir, j.projectName ?? '')
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const conflictNodes = (dryRun?.nodes ?? []).filter((n) => n.status === 'conflict')
  const hasAnyRename = conflictNodes.some((n) => (resolutions[n.key] ?? 'keep') === 'rename')
  const setAllConflictStrategy = (strategy: ConflictStrategy): void => {
    const next: Record<string, ConflictStrategy> = {}
    for (const n of conflictNodes) next[n.key] = strategy
    setResolutions(next)
  }

  const inspectNode = conflictNodes.find((n) => n.key === inspectKey) ?? null
  const availDiffTabs: Array<{ id: DiffTabId; label: string }> = []
  if (inspectNode != null) {
    if (inspectNode.promptLocal !== undefined || inspectNode.promptIncoming !== undefined) {
      availDiffTabs.push({ id: 'prompt', label: '提示词对比' })
    }
    if ((inspectNode.configChanges?.length ?? 0) > 0) {
      availDiffTabs.push({ id: 'config', label: '配置变更' })
    }
    if (inspectNode.templateLocal !== undefined || inspectNode.templateIncoming !== undefined) {
      availDiffTabs.push({ id: 'template', label: '固定模板对比' })
    }
  }
  const activeDiffTab: DiffTabId = availDiffTabs.some((t) => t.id === diffTab)
    ? diffTab
    : (availDiffTabs[0]?.id ?? 'prompt')
  const inspectRedline = inspectNode != null
    ? (activeDiffTab === 'prompt' && (inspectNode.promptLocal !== undefined || inspectNode.promptIncoming !== undefined)
      ? compareTexts(inspectNode.promptLocal ?? '', inspectNode.promptIncoming ?? '')
      : (activeDiffTab === 'template' && (inspectNode.templateLocal !== undefined || inspectNode.templateIncoming !== undefined)
        ? compareTexts(inspectNode.templateLocal ?? '', inspectNode.templateIncoming ?? '')
        : (availDiffTabs.length === 0 ? compareTexts(inspectNode.localContent ?? '', inspectNode.incomingContent) : null)))
    : null

  return h(Sheet, {
    title: '迁移与交接（.zip 导入导出）',
    className: 'sw-transfer-sheet',
    onClose: props.onClose,
    headAction: h('div', { className: 'sw-tr-hacts' },
      h('div', { className: 'sw-nlm-vseg sw-tr-tabs', role: 'group', 'aria-label': '迁移包类型' },
        h('button', { type: 'button', className: tab === 'scenario' ? 'on' : undefined, onClick: () => { setTab('scenario'); setErr('') } }, '场景包 (.zip)'),
        h('button', { type: 'button', className: tab === 'project' ? 'on' : undefined, onClick: () => { setTab('project'); setErr('') } }, '项目交接包 (.zip)'),
        h('button', { type: 'button', className: tab === 'templates' ? 'on' : undefined, onClick: () => { setTab('templates'); setErr('') } }, '模板资产 (.zip)'),
      ),
      h(InfoHelpButton, {
        title: '迁移与交接说明',
        items: [
          '场景包：含场景骨架、关联节点与依赖技能，导入前自动预演差异对比，冲突节点可逐项选择保留/覆盖/另存。',
          '项目交接包：全量打包项目目录与依赖场景快照，导入后自动注册场景并可立即打开。',
          '模板资产：独立导入导出全局格式、封面模板与配套材料模板。',
        ],
      }),
    ),
  },
    h('div', { style: { padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px', overflow: 'auto', flex: 1 } },
      err !== '' ? h('div', { className: 'sw-ferr', role: 'alert' }, err) : null,
      tab === 'scenario'
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
          // 导出场景包
          h('div', { style: { background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
              h('strong', { style: { fontSize: '13px' } }, '导出场景包：'),
              h('select', {
                className: 'sw-input sw-tr-sel',
                value: exportScId,
                onChange: (e: { target: { value: string } }) => setExportScId(e.target.value),
              },
                (props.scenarios ?? []).map((sc) => h('option', { key: sc.dir, value: sc.dir }, sc.name)),
              ),
              h('button', {
                type: 'button',
                className: 'sw-btn pri',
                disabled: exportScId === '' || exporting !== '',
                onClick: () => {
                  const url = API + '/transfer/scenario/export?dir=' + encodeURIComponent(exportScId)
                  void downloadZipFromUrl(url, 'scenario.scenario.zip', 'scenario')
                },
              }, exporting === 'scenario' ? '导出中…' : '下载 .scenario.zip'),
            ),
            h('div', { className: 'sw-dim', style: { fontSize: '12px' } }, '含场景骨架、关联节点与依赖技能（样式/封面/配套材料请至「模板资产」独立导出）。'),
          ),
          // 导入场景包
          h('div', { style: { background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
              h('strong', { style: { fontSize: '13px' } }, '导入场景包（含场景骨架、关联节点与依赖技能；导入前预演差异对比）：'),
              h('label', { className: 'sw-btn', style: { display: 'inline-flex', alignItems: 'center' } },
                scZipName !== '' ? scZipName : '选择 .zip 文件',
                h('input', {
                  type: 'file',
                  accept: '.zip',
                  style: { display: 'none' },
                  disabled: busy,
                  onChange: (e: { target: { files: FileList | null; value: string } }) => {
                    const f = e.target.files?.[0] ?? null
                    void handlePickScenarioZip(f)
                    e.target.value = ''
                  },
                }),
              ),
              busy ? h('span', { className: 'sw-dim' }, '正在解析预演…') : null,
            ),
            dryRun != null
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                dryRun.scenarioExists === true
                  ? h('div', {
                    style: {
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                      padding: '10px 12px',
                      borderRadius: '6px',
                      background: '#fffbeb',
                      border: '1px solid #f59e0b',
                      fontSize: '12.5px',
                      color: '#92400e',
                    },
                  },
                    h('div', { style: { fontWeight: 600 } },
                      '本地已存在同名场景「' + String(dryRun.manifest?.scenarioName || dryRun.targetScenarioId || '')
                      + '」（ID：' + String(dryRun.manifest?.scenarioId || dryRun.targetScenarioId || '') + '）'),
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' } },
                      h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', color: '#0f172a' } },
                        h('input', {
                          type: 'radio',
                          name: 'sc-import-mode',
                          checked: scImportMode === 'new',
                          onChange: () => {
                            setScImportMode('new')
                            setScTargetId(dryRun.suggestedScenarioId || dryRun.targetScenarioId || '')
                            setScTargetName(dryRun.suggestedScenarioName || '')
                          },
                        }),
                        h('span', null, '另存为新场景（推荐）'),
                      ),
                      h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', color: '#991b1b' } },
                        h('input', {
                          type: 'radio',
                          name: 'sc-import-mode',
                          checked: scImportMode === 'overwrite',
                          onChange: () => {
                            setScImportMode('overwrite')
                            setScTargetId(dryRun.manifest?.scenarioId || dryRun.targetScenarioId || '')
                            setScTargetName(dryRun.manifest?.scenarioName || '')
                          },
                        }),
                        h('span', null, '覆盖现有场景'),
                      ),
                    ),
                    scImportMode === 'overwrite'
                      ? h('div', { style: { fontSize: '12px', color: '#b91c1c' } },
                        '注意：将直接覆盖原场景目录 scenarios/'
                        + String(dryRun.manifest?.scenarioId || dryRun.targetScenarioId || '')
                        + '，原目录内同名文件会被替换。')
                      : null,
                  )
                  : null,
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', fontSize: '12.5px' } },
                  h('span', null, '目标场景 ID：'),
                  h('input', {
                    className: 'sw-input',
                    style: { width: '160px' },
                    value: scTargetId,
                    disabled: dryRun.scenarioExists === true && scImportMode === 'overwrite',
                    onInput: (e: { target: { value: string } }) => setScTargetId(e.target.value),
                  }),
                  !(dryRun.scenarioExists === true && scImportMode === 'overwrite')
                    ? h('span', null, '新场景名称：')
                    : null,
                  !(dryRun.scenarioExists === true && scImportMode === 'overwrite')
                    ? h('input', {
                      className: 'sw-input',
                      style: { width: '200px' },
                      placeholder: '新场景显示名称',
                      value: scTargetName,
                      onInput: (e: { target: { value: string } }) => setScTargetName(e.target.value),
                    })
                    : null,
                  h('span', { className: 'sw-badge sw-badge-ok' }, '新增 ' + String(dryRun.newCount ?? 0)),
                  h('span', { className: 'sw-badge' }, '一致 ' + String(dryRun.identicalCount ?? 0)),
                  (dryRun.conflictCount ?? 0) > 0
                    ? h('span', { className: 'sw-badge sw-badge-warn' }, '冲突 ' + String(dryRun.conflictCount))
                    : null,
                  h('span', { className: 'sw-grow' }),
                  h('button', {
                    type: 'button',
                    className: 'sw-btn pri',
                    disabled: busy || scTargetId.trim() === '',
                    onClick: () => { void doApplyScenarioImport() },
                  }, busy
                    ? '导入中…'
                    : (dryRun.scenarioExists === true && scImportMode === 'overwrite'
                      ? '确认覆盖导入'
                      : '确认导入为新场景')),
                ),
                (dryRun.skills?.length ?? 0) > 0
                  ? h('div', {
                    style: {
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                      padding: '8px 10px',
                      borderRadius: '6px',
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      fontSize: '12px',
                    },
                  },
                    h('div', { style: { fontWeight: 600, color: '#0f172a' } },
                      '随包技能（' + String(dryRun.skills?.length ?? 0) + ' 个）'),
                    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                      ...(dryRun.skills ?? []).map((sk) => {
                        const statusLabel = sk.inHost
                          ? '本机已注册'
                          : (sk.inDataRoot ? '待注册到本机' : '新安装')
                        const badgeCls = sk.inHost
                          ? 'sw-badge'
                          : (sk.inDataRoot ? 'sw-badge sw-badge-warn' : 'sw-badge sw-badge-ok')
                        return h('div', {
                          key: sk.name,
                          style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
                        },
                          h('strong', null, sk.name),
                          sk.title ? h('span', { className: 'sw-dim' }, sk.title) : null,
                          h('span', { className: badgeCls }, statusLabel),
                        )
                      }),
                    ),
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', marginTop: '2px' } },
                      h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' } },
                        h('input', {
                          type: 'checkbox',
                          checked: syncSkillsToHost,
                          onChange: (e: { target: { checked: boolean } }) => setSyncSkillsToHost(e.target.checked),
                        }),
                        h('span', null, '同时复制到本机全局 DSH 技能目录（通常无需勾选，工作台默认直读私有目录）'),
                      ),
                      (dryRun.skills ?? []).some((sk) => sk.inHost || sk.inDataRoot)
                        ? h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' } },
                          h('input', {
                            type: 'checkbox',
                            checked: overwriteSkills,
                            onChange: (e: { target: { checked: boolean } }) => setOverwriteSkills(e.target.checked),
                          }),
                          h('span', null, '覆盖本机已有同名技能（整目录替换，清除旧版冗余文件）'),
                        )
                        : null,
                    ),
                  )
                  : null,
                conflictNodes.length > 0
                  ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                    h('div', { className: 'sw-tr-cfhead' },
                      h('div', { style: { fontSize: '12px', fontWeight: 600, color: '#b45309' } },
                        '冲突节点（' + String(conflictNodes.length) + ' 个，可单选或批量设置策略）：'),
                      h('div', { className: 'sw-tr-bulk', role: 'group', 'aria-label': '批量设置冲突策略' },
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          onClick: () => setAllConflictStrategy('keep'),
                        }, '全部保留本地'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          onClick: () => setAllConflictStrategy('overwrite'),
                        }, '全部覆盖本地'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          onClick: () => setAllConflictStrategy('rename'),
                        }, '全部另存新节点'),
                      ),
                    ),
                    hasAnyRename
                      ? h('div', { className: 'sw-tr-tagbar' },
                        h('span', { style: { fontWeight: 600, color: '#0f172a' } }, '另存新节点自动标签：'),
                        h('input', {
                          className: 'sw-input',
                          style: { width: '220px', fontSize: '12px' },
                          maxLength: 20,
                          placeholder: '留空则不自动打标签',
                          'aria-label': '另存新节点自动标签',
                          value: renameTag,
                          onInput: (e: { target: { value: string } }) => setRenameTag(e.target.value),
                        }),
                        h(InfoHelpButton, {
                          title: '另存新节点自动标签说明',
                          items: [
                            '选择「另存新节点」的冲突条目会自动追加此自定义标签（最多 20 字），方便用户在节点管理与选择器中一眼分辨导入副本。',
                            '清空输入框后导入，则不会为另存新节点自动添加标签。',
                          ],
                        }),
                      )
                      : null,
                    h('div', { className: 'sw-tr-cflist' },
                      ...conflictNodes.map((n) => {
                        const displayName = conflictNodeDisplayName(n)
                        const fields = Array.isArray(n.changedFields) ? n.changedFields : []
                        const hoverParts = ['节点：' + displayName, '包内路径：' + n.key]
                        if (n.conflictKind === 'same-id-diff-key' && n.localKey) {
                          hoverParts.push('本地路径：' + n.localKey)
                        }
                        if (n.id) hoverParts.push('内部 ID：' + n.id)
                        return h('div', {
                          key: n.key,
                          className: 'sw-tr-cfrow' + (inspectKey === n.key ? ' on' : ''),
                          title: hoverParts.join('\n'),
                          onClick: () => setInspectKey(n.key),
                        },
                          h('div', { className: 'sw-tr-cfmain' },
                            h('span', { className: 'sw-tr-cftitle' }, displayName),
                            h('span', { className: 'sw-tr-badges' },
                              n.conflictKind === 'same-id-diff-key'
                                ? h('span', { className: 'sw-tr-badge is-id' }, '同节点不同分组')
                                : null,
                              n.tagsOnly === true
                                ? h('span', { className: 'sw-tr-badge is-tagonly' }, '仅标签变化')
                                : fields.map((f) => h('span', { key: f, className: 'sw-tr-badge' }, f)),
                            ),
                          ),
                          h('button', {
                            type: 'button',
                            className: 'sw-mini' + (inspectKey === n.key ? ' on' : ''),
                            onClick: (e: { stopPropagation(): void }) => {
                              e.stopPropagation()
                              setInspectKey(n.key)
                            },
                          }, '查看差异'),
                          h('select', {
                            className: 'sw-input',
                            style: { width: '192px', fontSize: '12px', flex: 'none' },
                            'aria-label': '冲突策略：' + displayName,
                            value: resolutions[n.key] ?? 'keep',
                            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                            onChange: (e: { target: { value: string } }) => {
                              const v = e.target.value as ConflictStrategy
                              setResolutions((prev) => ({ ...prev, [n.key]: v }))
                            },
                          },
                            h('option', { value: 'keep' }, '保留本地'),
                            h('option', { value: 'overwrite' }, '覆盖本地'),
                            h('option', { value: 'rename' }, '另存新节点并重写场景引用'),
                          ),
                        )
                      }),
                    ),
                  )
                  : null,
                inspectNode != null
                  ? h('div', { className: 'sw-tr-diffbox' },
                    h('div', { className: 'sw-tr-diffhead' },
                      h('div', { className: 'sw-tr-diffhead-l' },
                        h('span', { className: 'sw-tr-difftitle' }, '差异预览：' + conflictNodeDisplayName(inspectNode)),
                        h(InfoHelpButton, {
                          title: '节点技术信息',
                          items: [
                            '导入包路径：' + inspectNode.key,
                            ...(inspectNode.conflictKind === 'same-id-diff-key' && inspectNode.localKey
                              ? ['本地已有路径：' + inspectNode.localKey + '（同一节点在不同分组，覆盖将更新本地原路径并自动重写框架引用）']
                              : []),
                            ...(inspectNode.id ? ['内部 ID：' + inspectNode.id] : []),
                            ...(inspectNode.tagsOnly ? ['该节点仅自定义标签有变化，实质提示词与配置完全一致。'] : []),
                          ],
                        }),
                      ),
                      availDiffTabs.length > 0
                        ? h('div', { className: 'sw-nlm-vseg', role: 'group', 'aria-label': '差异对比维度' },
                          ...availDiffTabs.map((t) => h('button', {
                            key: t.id,
                            type: 'button',
                            className: activeDiffTab === t.id ? 'on' : undefined,
                            onClick: () => setDiffTab(t.id),
                          }, t.label)),
                        )
                        : null,
                    ),
                    h('div', { className: 'sw-tr-diffbody' },
                      activeDiffTab === 'config' && (inspectNode.configChanges?.length ?? 0) > 0
                        ? h('table', { className: 'sw-tr-cfgtable' },
                          h('thead', null,
                            h('tr', null,
                              h('th', { className: 'sw-tr-cfg-k' }, '配置项'),
                              h('th', null, '本地值'),
                              h('th', null, '导入包值'),
                            ),
                          ),
                          h('tbody', null,
                            ...(inspectNode.configChanges ?? []).map((chg) => h('tr', { key: chg.field },
                              h('td', { className: 'sw-tr-cfg-k' }, chg.label),
                              h('td', { className: 'sw-tr-cfg-loc' }, chg.local),
                              h('td', { className: 'sw-tr-cfg-inc' }, chg.incoming),
                            )),
                          ),
                        )
                        : inspectRedline != null
                          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                            h('div', { className: 'sw-dim', style: { fontSize: '11.5px' } },
                              activeDiffTab === 'template'
                                ? '固定模板正文对比（红删 = 本地旧版，绿增 = 导入包新版）'
                                : '提示词正文对比（红删 = 本地旧版，绿增 = 导入包新版）'),
                            h('div', { className: 'sw-tr-redline' },
                              ...inspectRedline.blocks.map((blk, bi) => h('div', { key: bi },
                                ...(blk.segments ?? []).map((seg, si) => {
                                  if (seg.kind === 'del') {
                                    return h('span', { key: si, style: { background: '#fee2e2', color: '#b91c1c', textDecoration: 'line-through' } }, seg.text)
                                  }
                                  if (seg.kind === 'ins') {
                                    return h('span', { key: si, style: { background: '#dcfce7', color: '#15803d' } }, seg.text)
                                  }
                                  return h('span', { key: si }, seg.text)
                                }),
                              )),
                            ),
                          )
                          : h('div', { className: 'sw-dim', style: { fontSize: '12px' } }, '无可展示的文本差异。'),
                    ),
                  )
                  : null,
              )
              : null,
          ),
        )
        : tab === 'project'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
            props.projectDir || (props.projects?.length ?? 0) > 0
              ? h('div', { style: { background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
                  h('strong', { style: { fontSize: '13px' } }, props.projectDir ? '导出当前项目交接包：' : '导出项目交接包：'),
                  props.projectDir
                    ? h('span', { className: 'sw-dim', style: { fontSize: '12px' } }, (props.projectName || props.projectDir))
                    : h('select', {
                      className: 'sw-input',
                      style: { width: '260px', minWidth: 0, maxWidth: '100%' },
                      'aria-label': '选择要导出的项目',
                      value: exportProjDir,
                      onChange: (e: { target: { value: string } }) => setExportProjDir(e.target.value),
                    },
                      (props.projects ?? []).map((p) => h('option', { key: p.dir, value: p.dir }, p.name)),
                    ),
                  h('span', { className: 'sw-grow' }),
                  h('button', {
                    type: 'button',
                    className: 'sw-btn pri',
                    disabled: (props.projectDir || exportProjDir) === '' || exporting !== '',
                    onClick: () => {
                      const targetDir = props.projectDir || exportProjDir
                      if (!targetDir) return
                      const url = API + '/transfer/project/export?dialog=' + encodeURIComponent(targetDir)
                        + '&includeDeliverables=' + (includeDeliverables ? '1' : '0')
                        + '&includeHistory=' + (includeHistory ? '1' : '0')
                      void downloadZipFromUrl(url, 'project.project.zip', 'project')
                    },
                  }, exporting === 'project' ? '导出中…' : '下载 .project.zip'),
                ),
                h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px' } },
                  h('span', { className: 'sw-dim' }, '自包含项目快照（固化版式、封面与运行时技能兜底），导入不影响本机全局库。'),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' } },
                    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', color: '#334155' } },
                      h('input', {
                        type: 'checkbox',
                        checked: includeDeliverables,
                        onChange: (e: { target: { checked: boolean } }) => setIncludeDeliverables(e.target.checked),
                      }),
                      h('span', null, '包含项目配套材料'),
                    ),
                    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', color: '#334155' } },
                      h('input', {
                        type: 'checkbox',
                        checked: includeHistory,
                        onChange: (e: { target: { checked: boolean } }) => setIncludeHistory(e.target.checked),
                      }),
                      h('span', null, '附带历史合稿与已出成品（体积通常较大；不勾选时接收方可在工作台随时重新一键合稿）'),
                    ),
                  ),
                ),
              )
              : null,
            h('div', { style: { background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' } },
              h('strong', { style: { fontSize: '13px' } }, '导入项目交接包（自包含项目快照，导入不影响本机全局库）：'),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
                h('label', { className: 'sw-btn', style: { display: 'inline-flex', alignItems: 'center' } },
                  projZipFile != null ? `${projZipFile.name} · ${formatFileSize(projZipFile.size)}` : '选择 .project.zip',
                  h('input', {
                    type: 'file',
                    accept: '.zip',
                    style: { display: 'none' },
                    disabled: busy,
                    onChange: (e: { target: { files: FileList | null; value: string } }) => {
                      const f = e.target.files?.[0] ?? null
                      handlePickProjectZip(f)
                      e.target.value = ''
                    },
                  }),
                ),
                h('input', {
                  className: 'sw-input',
                  style: { width: '220px' },
                  placeholder: '导入后项目名（可选，默认沿用包内名）',
                  value: projTargetName,
                  onInput: (e: { target: { value: string } }) => setProjTargetName(e.target.value),
                }),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: busy || projZipFile == null,
                  onClick: () => { void doImportProject() },
                }, busy ? '导入中…' : '导入并打开项目'),
              ),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '12px', color: '#334155' } },
                h('input', {
                  type: 'checkbox',
                  checked: projOverwriteSkills,
                  disabled: busy,
                  onChange: (e: { target: { checked: boolean } }) => setProjOverwriteSkills(e.target.checked),
                }),
                h('span', null, '覆盖本机已有同名技能（整目录替换，清除旧版冗余文件）'),
              ),
            ),
          )
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
            ...([
              {
                kind: 'format' as TemplateAssetKind,
                title: '样式模板库（.format.zip）',
                desc: '跨场景通用的版式与字体样式配置，导入同名时自动另存副本，内置种子永不被覆盖。',
                items: fmtItems,
                selId: selFmtId,
                setSelId: setSelFmtId,
                allLabel: `全部样式（${fmtItems.length} 份）`,
                ext: '.format.zip',
              },
              {
                kind: 'cover' as TemplateAssetKind,
                title: '封面库（.cover.zip）',
                desc: '完整打包/恢复封面排版 Markdown 与附带图片，跨项目与跨场景复用。',
                items: coverItems,
                selId: selCoverId,
                setSelId: setSelCoverId,
                allLabel: `全部封面（${coverItems.length} 份）`,
                ext: '.cover.zip',
              },
              {
                kind: 'deliverable' as TemplateAssetKind,
                title: '配套材料模板库（.deliverable.zip）',
                desc: '完整打包/恢复全局配套材料模板 Markdown 与图片资产，不含项目专属实例数据。',
                items: delivItems,
                selId: selDelivId,
                setSelId: setSelDelivId,
                allLabel: `全部模板（${delivItems.length} 份）`,
                ext: '.deliverable.zip',
              },
            ]).map((card) => h('div', {
              key: card.kind,
              style: {
                background: '#fff',
                border: '1px solid #e2e8f0',
                borderRadius: '8px',
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
                h('strong', { style: { fontSize: '13px', color: '#0f172a' } }, card.title),
                h('span', { className: 'sw-badge' }, String(card.items.length) + ' 份'),
              ),
              h('div', { className: 'sw-dim', style: { fontSize: '12px' } }, card.desc),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                h('select', {
                  className: 'sw-input sw-tr-sel',
                  style: { fontSize: '12.5px' },
                  value: card.selId,
                  disabled: card.items.length === 0,
                  onChange: (e: { target: { value: string } }) => card.setSelId(e.target.value),
                },
                  h('option', { value: '' }, card.items.length > 0 ? card.allLabel : '（库内暂无条目）'),
                  ...card.items.map((it) => h('option', { key: it.id, value: it.id }, it.name + (it.builtin ? '（内置）' : ''))),
                ),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: card.items.length === 0 || exporting !== '',
                  onClick: () => {
                    const q = card.selId !== '' ? ('?id=' + encodeURIComponent(card.selId)) : ''
                    const url = API + '/transfer/' + card.kind + '/export' + q
                    void downloadZipFromUrl(url, card.kind + card.ext, card.kind)
                  },
                }, exporting === card.kind ? '导出中…' : ('导出 ' + card.ext)),
                h('span', { className: 'sw-grow' }),
                h('label', {
                  className: 'sw-btn',
                  style: { display: 'inline-flex', alignItems: 'center', cursor: importingKind !== '' ? 'default' : 'pointer' },
                },
                  importingKind === card.kind ? '导入中…' : ('导入 ' + card.ext),
                  h('input', {
                    type: 'file',
                    accept: '.zip',
                    style: { display: 'none' },
                    disabled: importingKind !== '',
                    onChange: (e: { target: { files: FileList | null; value: string } }) => {
                      const f = e.target.files?.[0] ?? null
                      void doImportTemplateAsset(card.kind, f)
                      e.target.value = ''
                    },
                  }),
                ),
              ),
            )),
          ),
    ),
  )
}
