/**
 * 首页「导入已有方案」两步弹窗（从 entry.ts 独立拆出，保持模块体积低于 2,500 行门禁）。
 */
import { createElement as h, useMemo, useRef, useState } from 'react'
import { API } from './http.js'
import { InfoHelpButton, Sheet, UiIcon, fileDataUrl } from './ui-shared.js'
import { UiSelectMenu } from './ui-select-menu.js'
import {
  DEFAULT_IMPORT_MAX_TREE_DEPTH,
  foldImportSections,
  normalizeImportMaxTreeDepth,
  suggestImportTreeForSections,
} from '../importfold.js'
import type { ScenarioView } from '../api.js'

export interface ImportPreviewSection {
  i: number
  level: number
  rawTitle: string
  title: string
  bodyMd: string
  children: number[]
  images: Array<{ relPath: string }>
  comments: Array<{ text: string }>
  warnings: string[]
}

export interface ImportPreviewData {
  stagingId: string
  suggestedName: string
  defaultMaxTreeDepth?: number
  parsed: {
    fileName: string
    sections: ImportPreviewSection[]
    warnings: string[]
    inferredHeadings?: boolean
    stats: { headings: number; elements: number; tables: number; images: number; comments: number; revisions: number }
  }
  treeDefaults: Array<{ i: number; include: boolean; role: 'module' | 'task'; hasLeadBody: boolean; hasPlannedLead?: boolean }>
  libMatches: Array<{ key: string; title: string; skills?: string[]; acceptanceCount?: number } | null>
  defaultPrereqScenario?: string
  defaultPrereqNodes?: number
  defaultPrereqTitles?: string[]
  prereqScenarios?: Array<{ name: string; count: number; titles: string[] }>
}

const DEFAULT_PREREQ_VALUE = '__default__'

const IMPORT_DEPTH_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 2, label: '2 级' },
  { value: 3, label: '3 级' },
  { value: 4, label: '4 级（推荐）' },
  { value: 9, label: '全部层级' },
]

export interface ImportRowState {
  i: number
  include: boolean
  role: 'module' | 'task'
  title: string
  useLibPrompt: boolean
  libKey: string
}

/** 首页「导入已有方案」两步弹窗：选文件预解析 → 核对目录树与告警 → 直接建无场景项目 */
export function ImportProjectModal(props: {
  scenarios?: ScenarioView[]
  onClose: () => void
  onCreated: (dir: string, name: string, stats: { doneTasks: number; plannedTasks: number; libMatchedTasks?: number; prereqNodes?: number }) => void
  toast: (s: string) => void
}): unknown {
  const [step, setStep] = useState<1 | 2>(1)
  const [dragOver, setDragOver] = useState(false)
  const [parsing, setParsing] = useState(false)
  const [parseErr, setParseErr] = useState('')
  const [preview, setPreview] = useState<ImportPreviewData | null>(null)
  const [maxTreeDepth, setMaxTreeDepth] = useState<number>(DEFAULT_IMPORT_MAX_TREE_DEPTH)
  const [projName, setProjName] = useState('')
  const [rows, setRows] = useState<ImportRowState[]>([])
  const [importComments, setImportComments] = useState(true)
  const [prereqScenario, setPrereqScenario] = useState(DEFAULT_PREREQ_VALUE)
  const [includePrereqs, setIncludePrereqs] = useState(true)
  const [creating, setCreating] = useState(false)
  const [createErr, setCreateErr] = useState('')
  const fileRef = useRef<HTMLInputElement | null>(null)

  const foldedView = useMemo(
    () => (preview == null ? null : foldImportSections(preview.parsed.sections, maxTreeDepth)),
    [preview, maxTreeDepth],
  )

  const buildRowsForDepth = (data: ImportPreviewData, depth: number): ImportRowState[] => {
    const folded = foldImportSections(data.parsed.sections, depth)
    const defaults = suggestImportTreeForSections(folded.sections)
    return folded.sections.map((sec, idx) => {
      const def = defaults[idx]
      const hit = data.libMatches[sec.i] ?? null
      return {
        i: sec.i,
        include: def?.include ?? true,
        role: def?.role ?? 'module',
        title: sec.title,
        useLibPrompt: hit != null,
        libKey: hit?.key ?? '',
      }
    })
  }

  const switchTreeDepth = (nextDepth: number): void => {
    const norm = normalizeImportMaxTreeDepth(nextDepth)
    setMaxTreeDepth(norm)
    if (preview != null) {
      setRows(buildRowsForDepth(preview, norm))
    }
  }

  const handleFile = async (f: File): Promise<void> => {
    if (parsing) return
    if (!/\.(docx|md|txt)$/i.test(f.name)) {
      setParseErr('只支持 .docx / .md / .txt（.doc / .wps 请先在 Word 中另存为 .docx）')
      return
    }
    const isDocx = /\.docx$/i.test(f.name)
    const maxBytes = isDocx ? 200 * 1024 * 1024 : 30 * 1024 * 1024
    if (f.size > maxBytes) {
      setParseErr(isDocx ? '文件超过 200MB 上限，请精简后再导入' : '文件超过 30MB 上限，请精简后再导入')
      return
    }
    setParsing(true)
    setParseErr('')
    try {
      const dataUrl = await fileDataUrl(f)
      if (dataUrl === '') {
        setParseErr('读取本地文件失败，请重试')
        return
      }
      const r = await fetch(API + '/project/import-preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: f.name, data: dataUrl }),
      })
      const txt = await r.text()
      let j: Partial<ImportPreviewData> & { ok?: boolean; error?: string } = {}
      try { j = JSON.parse(txt) as typeof j } catch {
        setParseErr('解析响应异常（HTTP ' + String(r.status) + '）：' + txt.slice(0, 140))
        return
      }
      if (!r.ok || j.ok !== true || j.parsed == null || typeof j.stagingId !== 'string') {
        setParseErr(String(j.error ?? ('解析失败（HTTP ' + String(r.status) + '）')))
        return
      }
      const data = j as ImportPreviewData
      const initDepth = normalizeImportMaxTreeDepth(data.defaultMaxTreeDepth)
      setPreview(data)
      setMaxTreeDepth(initDepth)
      setProjName(data.suggestedName || '')
      setRows(buildRowsForDepth(data, initDepth))
      setImportComments(true)
      const recSc = typeof data.defaultPrereqScenario === 'string' ? data.defaultPrereqScenario.trim() : ''
      setPrereqScenario(recSc !== '' ? recSc : DEFAULT_PREREQ_VALUE)
      setIncludePrereqs(true)
      setCreateErr('')
      setStep(2)
    } catch (e) {
      setParseErr('上传或解析失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setParsing(false)
    }
  }

  const submitCreate = async (): Promise<void> => {
    if (preview == null || creating) return
    const nm = projName.trim()
    if (nm === '') { setCreateErr('请填写项目名称'); return }
    if (!rows.some((x) => x.include)) { setCreateErr('请至少勾选一个章节'); return }
    setCreating(true)
    setCreateErr('')
    try {
      const r = await fetch(API + '/project/import-create', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stagingId: preview.stagingId,
          name: nm,
          items: rows.map((x) => ({
            i: x.i,
            include: x.include,
            role: x.role,
            title: x.title.trim(),
            useLibPrompt: x.useLibPrompt,
            ...(x.libKey !== '' ? { libKey: x.libKey } : {}),
          })),
          maxTreeDepth,
          importComments,
          includePrereqs,
          ...(includePrereqs
            ? (prereqScenario === DEFAULT_PREREQ_VALUE || prereqScenario === ''
              ? { prereqMode: 'default' }
              : { prereqScenario })
            : {}),
        }),
      })
      const txt = await r.text()
      let j: { ok?: boolean; error?: string; dir?: string; name?: string; stats?: { doneTasks?: number; plannedTasks?: number; libMatchedTasks?: number; prereqNodes?: number } } = {}
      try { j = JSON.parse(txt) as typeof j } catch {
        setCreateErr('创建响应异常（HTTP ' + String(r.status) + '）')
        return
      }
      if (!r.ok || j.ok !== true || typeof j.dir !== 'string') {
        setCreateErr(String(j.error ?? ('创建项目失败（HTTP ' + String(r.status) + '）')))
        return
      }
      props.onCreated(j.dir, j.name ?? nm, {
        doneTasks: Number(j.stats?.doneTasks ?? 0),
        plannedTasks: Number(j.stats?.plannedTasks ?? 0),
        libMatchedTasks: Number(j.stats?.libMatchedTasks ?? 0),
        prereqNodes: Number(j.stats?.prereqNodes ?? 0),
      })
    } catch (e) {
      setCreateErr('创建项目失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setCreating(false)
    }
  }

  const sections = foldedView?.sections ?? []
  const foldedMetaByIndex = foldedView?.foldedMetaByIndex ?? {}
  const foldedTotal = foldedView?.foldedTotal ?? 0
  const libMatches = preview?.libMatches ?? []
  const libMatchedCount = rows.filter((r) => libMatches[r.i] != null).length
  const libCheckedCount = rows.filter((r) => libMatches[r.i] != null && r.useLibPrompt).length
  const hasLibMatches = libMatchedCount > 0
  const allLibChecked = hasLibMatches && rows.every((r) => libMatches[r.i] == null || r.useLibPrompt)

  let chapCount = 0
  let secCount = 0
  let withBodyCount = 0
  let blankCount = 0
  rows.forEach((r, idx) => {
    if (!r.include) return
    const sec = sections[idx]
    if (sec == null) return
    const hasBody = sec.bodyMd.trim() !== ''
    if (r.role === 'module') {
      chapCount += 1
      if (hasBody) { secCount += 1; withBodyCount += 1 }
    } else {
      secCount += 1
      if (hasBody) withBodyCount += 1
      else blankCount += 1
    }
  })

  return h(Sheet, {
    title: '导入已有方案',
    subMeta: step === 2 && preview?.parsed.fileName
      ? h('span', { className: 'sw-badge' }, preview.parsed.fileName)
      : undefined,
    headAction: h(InfoHelpButton, {
      title: '导入已有方案说明',
      items: [
        '支持 .docx（单文件上限 200MB）/ .md / .txt（单文件上限 30MB）；不绑定场景，按原文档目录结构直接创建项目。',
        '旧版 .doc / .wps 文档请先在 Word 中另存为 .docx 后再导入。',
        '自动识别标题层级、正文加粗、表格、图片与批注；Word 自绘流程图 / SmartArt 建议先截图插图，复杂合并表格导入后请核对。',
      ],
    }),
    wide: true,
    onClose: () => { if (!parsing && !creating) props.onClose() },
    footer: step === 1
      ? undefined
      : h('div', { className: 'sw-sheet-f' },
        h('label', { className: 'sw-pi-lib', style: { fontSize: '12.5px' } },
          h('input', {
            type: 'checkbox',
            checked: importComments,
            disabled: creating,
            onChange: (e: { target: { checked: boolean } }) => setImportComments(e.target.checked),
          }),
          '导入 Word 批注到批注区' + ((preview?.parsed.stats.comments ?? 0) > 0 ? '（' + String(preview?.parsed.stats.comments) + ' 条）' : ''),
        ),
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: creating,
          onClick: () => { setStep(1); setParseErr(''); setCreateErr('') },
        }, h(UiIcon, { name: 'refresh' }), '重新选文件'),
        h('button', { type: 'button', className: 'sw-btn', disabled: creating, onClick: props.onClose }, '取消'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: creating || projName.trim() === '' || !rows.some((x) => x.include),
          onClick: () => { void submitCreate() },
        }, h(UiIcon, { name: 'upload' }), creating ? '正在创建项目…' : '导入并创建项目'),
      ),
  },
    step === 1
      ? h('div', { className: 'sw-form' },
        h('input', {
          ref: fileRef,
          type: 'file',
          accept: '.docx,.md,.txt',
          style: { display: 'none' },
          onChange: (e: { target: { files?: FileList | null; value: string } }) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f != null) void handleFile(f)
          },
        }),
        h('div', {
          className: 'sw-pi-drop' + (dragOver ? ' over' : ''),
          role: 'button',
          tabIndex: 0,
          onClick: () => { if (!parsing) fileRef.current?.click() },
          onKeyDown: (e: { key: string; preventDefault(): void }) => {
            if ((e.key === 'Enter' || e.key === ' ') && !parsing) { e.preventDefault(); fileRef.current?.click() }
          },
          onDragOver: (e: { preventDefault(): void }) => { e.preventDefault(); if (!parsing) setDragOver(true) },
          onDragLeave: () => setDragOver(false),
          onDrop: (e: { preventDefault(): void; dataTransfer?: { files?: FileList | null } }) => {
            e.preventDefault()
            setDragOver(false)
            const f = e.dataTransfer?.files?.[0]
            if (f != null) void handleFile(f)
          },
        },
          h('div', { className: 'sw-pi-drop-t' }, parsing ? '正在解析文档结构、表格与图片，大文档约需 10–40 秒…' : '点击选择文件，或将方案文档拖拽到这里'),
          h('div', { className: 'sw-pi-drop-s' }, parsing ? '请稍候，解析完成后将进入目录确认页' : '支持 .docx（单文件上限 200MB）/ .md / .txt（单文件上限 30MB）'),
        ),
        parseErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, parseErr),
      )
      : h('div', { className: 'sw-form' },
        h('div', { className: 'sw-newrow' },
          h('span', { style: { fontSize: '13px', fontWeight: 600, flex: 'none' } }, '项目名称'),
          h('input', {
            className: 'sw-input',
            value: projName,
            disabled: creating,
            placeholder: '输入项目名称',
            onInput: (e: { target: { value: string } }) => setProjName(e.target.value),
          }),
        ),
        h('div', { className: 'sw-pi-stats' },
          '识别 ' + String(chapCount) + ' 章 ' + String(secCount) + ' 节'
          + (foldedTotal > 0 ? '（已将 ' + String(foldedTotal) + ' 个深层子标题折入正文）' : '') + ' · '
          + '有正文 ' + String(withBodyCount) + ' 节（直接导入） / 空白 ' + String(blankCount) + ' 节（待生成） · '
          + '图片 ' + String(preview?.parsed.stats.images ?? 0) + ' 张 · '
          + '表格 ' + String(preview?.parsed.stats.tables ?? 0) + ' 张 · '
          + '批注 ' + String(preview?.parsed.stats.comments ?? 0) + ' 条',
        ),
        hasLibMatches
          ? h('div', { className: 'sw-pi-lib-banner', role: 'status' },
            '已自动匹配到 ' + String(libMatchedCount) + ' 节同名节点库提示词（默认套用'
            + (libCheckedCount !== libMatchedCount ? '，当前已勾选 ' + String(libCheckedCount) + ' 节' : '')
            + '）',
          )
          : null,
        h('div', { className: 'sw-pi-depth-note' }, '1–9 级标题均已识别；超出所选深度的子标题自动作为正文小节并入上级节点，导出 Word 时仍保留原层级目录'),
        (() => {
          const prereqScList = Array.isArray(preview?.prereqScenarios) ? preview!.prereqScenarios : []
          const selectedSc = prereqScList.find((s) => s.name === prereqScenario) ?? null
          const previewTitles = selectedSc != null
            ? selectedSc.titles
            : (prereqScenario === DEFAULT_PREREQ_VALUE || prereqScenario === ''
              ? ['项目关键信息确认']
              : (preview?.defaultPrereqTitles ?? ['项目关键信息确认']))
          const previewSummary = previewTitles.length > 0
            ? previewTitles.slice(0, 4).join('、') + (previewTitles.length > 4 ? ` 等 ${previewTitles.length} 项` : '')
            : '项目关键信息确认'
          return h('div', { className: 'sw-pi-prereq' },
            h('label', { className: 'sw-pi-lib', title: '默认带入前置环节（doc=false 表单/过程节点），用于封面变量与重跑引用，不进入正文合稿' },
              h('input', {
                type: 'checkbox',
                checked: includePrereqs,
                disabled: creating,
                onChange: (e: { target: { checked: boolean } }) => setIncludePrereqs(e.target.checked),
              }),
              '带入前置环节（不进正文合稿）',
            ),
            includePrereqs
              ? [
                prereqScList.length > 0
                  ? h(UiSelectMenu, {
                    key: 'sel',
                    className: 'sw-pi-prereq-sel',
                    block: true,
                    style: { width: 'auto', minWidth: '190px', maxWidth: '340px', height: '30px', minHeight: '30px' },
                    value: prereqScenario,
                    disabled: creating,
                    ariaLabel: '选择前置环节来源',
                    searchable: prereqScList.length + 1 > 8,
                    searchPlaceholder: '搜索场景…',
                    options: [
                      ...prereqScList.map((s) => ({
                        value: s.name,
                        label: s.name,
                        badge: `${String(s.count)} 项`,
                        title: `${s.name}（${String(s.count)} 项）`,
                      })),
                      { value: DEFAULT_PREREQ_VALUE, label: '内置通用前置环节（项目关键信息确认）' },
                    ],
                    onChange: (v: string) => setPrereqScenario(v),
                  })
                  : null,
                h('span', { key: 'hint', className: 'sw-pi-depth-lbl' },
                  prereqScList.length === 0
                    ? '默认带入：通用前置环节（项目关键信息确认），不进正文合稿'
                    : `将带入：${previewSummary}`,
                ),
              ]
              : null,
          )
        })(),
        (preview?.parsed.warnings.length ?? 0) > 0
          ? h('div', { className: 'sw-pi-warn', role: 'status' },
            ...(preview?.parsed.warnings ?? []).map((w, wi) => h('div', { key: wi }, '⚠ ' + w)),
          )
          : null,
        h('div', { className: 'sw-pi-tools' },
          h('div', { className: 'sw-pi-depth-wrap' },
            h('span', { className: 'sw-pi-depth-lbl' }, '目录拆分深度'),
            h('div', { className: 'sw-pi-depth-seg', role: 'group', 'aria-label': '目录拆分深度' },
              ...IMPORT_DEPTH_OPTIONS.map((opt) => h('button', {
                key: String(opt.value),
                type: 'button',
                className: 'sw-pi-depth-btn' + (maxTreeDepth === opt.value ? ' on' : ''),
                disabled: creating,
                'aria-pressed': maxTreeDepth === opt.value,
                onClick: () => switchTreeDepth(opt.value),
              }, opt.label)),
            ),
          ),
          h('button', {
            className: 'sw-mini',
            disabled: creating,
            onClick: () => setRows((prev) => prev.map((r) => ({ ...r, include: true }))),
          }, '全选'),
          h('button', {
            className: 'sw-mini',
            disabled: creating,
            onClick: () => setRows((prev) => prev.map((r) => ({ ...r, include: !r.include }))),
          }, '反选'),
          hasLibMatches
            ? h('button', {
              className: 'sw-mini',
              disabled: creating,
              onClick: () => setRows((prev) => prev.map((r) => (libMatches[r.i] != null ? { ...r, useLibPrompt: !allLibChecked } : r))),
            }, allLibChecked ? '取消批量复用节点库提示词' : '批量复用命中节点库提示词')
            : null,
        ),
        h('div', { className: 'sw-pi-tree' },
          ...rows.map((r, idx) => {
            const sec = sections[idx]
            if (sec == null) return null
            const hasBody = sec.bodyMd.trim() !== ''
            let hasCheckedChild = false
            for (let j = idx + 1; j < rows.length; j += 1) {
              const nextSec = sections[j]
              if (nextSec == null) continue
              if (nextSec.level <= sec.level) break
              if (rows[j].include) {
                hasCheckedChild = true
                break
              }
            }
            const match = libMatches[sec.i] ?? null
            const foldedMeta = foldedMetaByIndex[sec.i]
            const indent = Math.max(0, Math.min(5, sec.level - 1)) * 16
            return h('div', { key: r.i, className: 'sw-pi-row' + (r.include ? '' : ' off') },
              h('input', {
                type: 'checkbox',
                checked: r.include,
                disabled: creating,
                onChange: (e: { target: { checked: boolean } }) => {
                  const checked = e.target.checked
                  setRows((prev) => prev.map((x, k) => (k === idx ? { ...x, include: checked } : x)))
                },
              }),
              h('input', {
                className: 'sw-pi-title',
                style: { marginLeft: String(indent) + 'px' },
                value: r.title,
                disabled: creating,
                onInput: (e: { target: { value: string } }) => {
                  const val = e.target.value
                  setRows((prev) => prev.map((x, k) => (k === idx ? { ...x, title: val } : x)))
                },
              }),
              h('button', {
                type: 'button',
                className: 'sw-pi-pill' + (r.role === 'module' ? ' mod' : ''),
                disabled: creating,
                title: '点击切换「章（分组模块）」与「节（正文任务）」',
                onClick: () => setRows((prev) => prev.map((x, k) => (k === idx ? { ...x, role: x.role === 'module' ? 'task' : 'module' } : x))),
              }, r.role === 'module' ? '章' : '节'),
              r.role === 'module' && hasBody
                ? h('span', { className: 'sw-pi-tag lead', title: '保留为目录树，并在下方自动创建同名正文节点；合稿导出不产生重复标题' }, '含正文')
                : r.role === 'module'
                  ? (hasCheckedChild
                    ? h('span', { className: 'sw-pi-tag blank', title: '仅保留为目录树分组，不自动创建空正文节点' }, '纯目录')
                    : h('span', { className: 'sw-pi-tag blank', title: '保留为目录树，并在下方自动创建同名待生成节点；可直接编辑或 AI 生成' }, '待生成'))
                  : hasBody
                    ? h('span', { className: 'sw-pi-tag ok' }, '有正文')
                    : h('span', { className: 'sw-pi-tag blank' }, '空白·待生成'),
              foldedMeta != null && foldedMeta.count > 0
                ? h('span', {
                  className: 'sw-pi-tag sub',
                  title: '已折入正文的深层子标题：' + foldedMeta.titles.join('、') + (foldedMeta.count > foldedMeta.titles.length ? ' 等' : ''),
                }, '含 ' + String(foldedMeta.count) + ' 个子标题')
                : null,
              match != null
                ? h('label', {
                  className: 'sw-pi-lib',
                  title: '命中节点库：' + match.key
                    + (match.skills != null && match.skills.length > 0 ? ' · 技能：' + match.skills.join('、') : '')
                    + (match.acceptanceCount != null && match.acceptanceCount > 0 ? ' · 验收 ' + String(match.acceptanceCount) + ' 条' : ''),
                },
                  h('input', {
                    type: 'checkbox',
                    checked: r.useLibPrompt,
                    disabled: creating,
                    onChange: (e: { target: { checked: boolean } }) => {
                      const checked = e.target.checked
                      setRows((prev) => prev.map((x, k) => (k === idx ? { ...x, useLibPrompt: checked } : x)))
                    },
                  }),
                  '复用库提示词',
                )
                : null,
            )
          }),
        ),
        createErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, createErr),
      ),
  )
}
