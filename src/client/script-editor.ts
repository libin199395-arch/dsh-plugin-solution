/**
 * 节点「脚本直出」前端编辑器与试运行面板（`src/client/script-editor.ts`）：
 *  - 供项目内「节点配置」（`unit-panel.ts`）与「节点管理」（`node-manager.ts`）复用；
 *  - 统一渲染单层 `.sw-block` 卡片（单行 `.sw-block-h` 块头 + 柔和浅/深双主题 Tab 缩进代码框）；
 *  - 提供「试运行」（内存干跑预览主产物、附加产物与日志，不写盘不改板子）；
 *  - 提供「AI 生成代码」（触发 `SW_OPEN_IM_SCRIPT_ASSIST_EVENT` 自动在右侧并排工作台助手新建专属会话并预填引导语）；
 *  - 支持工作台助手热更新防吞改冲突提示条（载入最新脚本 / 保留当前手改）。
 */

import { createElement as h, useEffect, useRef, useState } from 'react'
import type { UnitLibraryPresetResponse } from '../api.js'
import { API, apiGet, apiPost } from './http.js'
import { InfoHelpButton } from './ui-shared.js'
import { UiSelectMenu } from './ui-select-menu.js'
import { UnitLibraryPresetActions, UnitLibraryPresetComparePanel } from './unit-library-preset.js'

export const SW_OPEN_IM_SCRIPT_ASSIST_EVENT = 'sw-open-im-script-assist'

export interface OpenImScriptAssistDetail {
  prompt: string
  scope: 'project' | 'library'
  createNewThread?: boolean
  threadTitle?: string
}

export function openImScriptAssist(detail: OpenImScriptAssistDetail): void {
  if (typeof window === 'undefined') return
  try {
    window.dispatchEvent(new CustomEvent<OpenImScriptAssistDetail>(SW_OPEN_IM_SCRIPT_ASSIST_EVENT, { detail }))
  } catch { /* 忽略非浏览器环境 */ }
}

export interface UnitScriptOutputPreviewView {
  rel: string
  bytes: number
  preview: string
  truncated: boolean
}

export interface UnitScriptTestResultView {
  ok: boolean
  elapsedMs: number
  logs: string[]
  mainOutput: UnitScriptOutputPreviewView | null
  products: UnitScriptOutputPreviewView[]
  error?: string
  line?: number
  column?: number
  sampleUsed?: string
}

export interface UnitScriptEditorProps {
  scope: 'project' | 'library'
  dialog?: string
  unitId?: string
  scenarioDir?: string
  nodeKey?: string
  nodeTitle: string
  /** 项目内是否存在其他同名任务节（仅同名时在预填引导语中附节点编号消歧） */
  hasDuplicateTitle?: boolean
  value: string
  onChange: (next: string) => void
  products?: ReadonlyArray<string>
  preset?: UnitLibraryPresetResponse | null
  presetBusy?: boolean
  presetError?: string
  compareOpen?: boolean
  onToggleCompare?: () => void
  onReloadPreset?: () => void
  askReset?: boolean
  onSetAskReset?: (open: boolean) => void
  onConfirmReset?: () => void
  resetBusy?: boolean
  externalUpdate?: { code: string; label?: string } | null
  onAcceptExternal?: () => void
  onKeepLocal?: () => void
  warning?: string
  loadError?: string
  sampleProjects?: ReadonlyArray<{ dir: string; name: string }>
  rows?: number
  toast?: (s: string) => void
}

const SCRIPT_API_HELP_ITEMS: readonly string[] = [
  '执行模型：服务端 node:vm 受控沙箱 0 Token 直出，支持直接 return 主产物文本/Buffer（或调 ctx.writeOutput），也兼容 async function run(ctx) { ... }。',
  '输入上下文：ctx.vars（项目表单变量）、ctx.unit（{id, title, output, products}）、ctx.deps（含上游主产物与附加产物 files）、ctx.findDep(关键词)、ctx.materials（挂载材料）。',
  '文件句柄：每个 FileRef 提供 { rel, name, ext, exists, bytes, readText(), readBytes(), readJson() }。',
  '内置工具 ctx.kit：parseXlsxBuffer / renderXlsxToMarkdown / editXlsxBuffer / buildXlsxBuffer / parseDocxToMarkdown / parsePdfBuffer / parseMarkdownTables / renderMarkdownTable / recalcMarkdownTables。',
  '输出与安全：附加产物请用 ctx.writeProduct(已声明文件名或相对路径, 内容)；ctx.log(...) 打印调试日志；严禁 require / import / fs / process。',
]

function fmtBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function UnitScriptEditor(props: UnitScriptEditorProps): ReturnType<typeof h> {
  const [testing, setTesting] = useState(false)
  const [testRes, setTestRes] = useState<UnitScriptTestResultView | null>(null)
  const [testErr, setTestErr] = useState('')
  const [previewExpanded, setPreviewExpanded] = useState(true)
  const [samples, setSamples] = useState<Array<{ dir: string; name: string }>>(
    () => (Array.isArray(props.sampleProjects) ? [...props.sampleProjects] : []),
  )
  const [sampleDialog, setSampleDialog] = useState('')
  const taRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    setTestRes(null)
    setTestErr('')
  }, [props.scope, props.dialog, props.unitId, props.nodeKey])

  useEffect(() => {
    if (props.scope !== 'library') return
    if (Array.isArray(props.sampleProjects) && props.sampleProjects.length > 0) {
      setSamples([...props.sampleProjects])
      return
    }
    let alive = true
    void apiGet<{ ok?: boolean; dialogs?: Array<{ dir?: string; name?: string }> }>(API + '/dialogs')
      .then((j) => {
        if (!alive || !Array.isArray(j.dialogs)) return
        const list = j.dialogs
          .filter((d) => typeof d.dir === 'string' && d.dir.trim() !== '')
          .map((d) => ({ dir: String(d.dir), name: String(d.name || d.dir) }))
        setSamples(list)
      })
      .catch(() => { /* 无样本项目静默回退空依赖干跑 */ })
    return () => { alive = false }
  }, [props.scope, props.sampleProjects])

  const handleAiAssist = (): void => {
    const cleanTitle = (props.nodeTitle || '').trim() || (props.unitId || props.nodeKey || '当前节点')
    const cleanUid = (props.unitId ?? '').trim()
    const prompt = props.scope === 'project'
      ? (props.hasDuplicateTitle === true && cleanUid !== ''
        ? `请帮当前项目节点《${cleanTitle}》（编号 ${cleanUid}）编写直出脚本，我的需求是：`
        : `请帮当前项目节点《${cleanTitle}》编写直出脚本，我的需求是：`)
      : `请帮节点库节点《${cleanTitle}》编写直出脚本，我的需求是：`
    openImScriptAssist({
      prompt,
      scope: props.scope,
      createNewThread: true,
      threadTitle: '直出脚本 · ' + cleanTitle,
    })
  }

  const handleDryRun = async (): Promise<void> => {
    if (testing) return
    if (props.value.trim() === '') {
      setTestErr('请先编写脚本代码后再试运行')
      setTestRes(null)
      return
    }
    setTesting(true)
    setTestErr('')
    try {
      const endpoint = props.scope === 'project'
        ? API + '/unit/script/test'
        : API + '/library/scenario-node/script-test'
      const body = props.scope === 'project'
        ? { dialog: props.dialog ?? '', id: props.unitId ?? '', code: props.value }
        : {
          dir: props.scenarioDir ?? '',
          key: props.nodeKey ?? '',
          code: props.value,
          ...(sampleDialog !== '' ? { sampleDialog } : {}),
        }
      const j = await apiPost<Partial<UnitScriptTestResultView> & { ok?: boolean; error?: string }>(endpoint, body)
      if (typeof j.elapsedMs === 'number') {
        setTestRes({
          ok: j.ok === true,
          elapsedMs: j.elapsedMs,
          logs: Array.isArray(j.logs) ? j.logs : [],
          mainOutput: j.mainOutput ?? null,
          products: Array.isArray(j.products) ? j.products : [],
          ...(typeof j.error === 'string' ? { error: j.error } : {}),
          ...(typeof j.line === 'number' ? { line: j.line } : {}),
          ...(typeof j.column === 'number' ? { column: j.column } : {}),
          ...(typeof j.sampleUsed === 'string' ? { sampleUsed: j.sampleUsed } : {}),
        })
        setPreviewExpanded(true)
      } else {
        setTestRes(null)
        setTestErr(String(j.error ?? '试运行请求失败'))
      }
    } catch (e: unknown) {
      setTestRes(null)
      setTestErr(e instanceof Error ? e.message : String(e))
    } finally {
      setTesting(false)
    }
  }

  const handleKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab') return
    e.preventDefault()
    const el = taRef.current
    if (el == null) return
    const start = el.selectionStart ?? 0
    const end = el.selectionEnd ?? start
    const cur = props.value
    const next = cur.slice(0, start) + '  ' + cur.slice(end)
    props.onChange(next)
    setTimeout(() => {
      if (taRef.current != null) {
        taRef.current.selectionStart = start + 2
        taRef.current.selectionEnd = start + 2
      }
    }, 0)
  }

  const hasLoadError = typeof props.loadError === 'string' && props.loadError.trim() !== ''

  return h('div', { className: 'sw-block' },
    h('div', { className: 'sw-block-h' },
      h('span', null, '直出脚本'),
      h(InfoHelpButton, {
        compact: true,
        title: '直出脚本编写说明',
        items: SCRIPT_API_HELP_ITEMS,
      }),
      h('span', { className: 'sw-grow' }),
      props.scope === 'library' && samples.length > 0
        ? h(UiSelectMenu, {
          className: 'sw-script-sample',
          ariaLabel: '试运行样本项目',
          title: '可选：选择一个已有项目作为试运行数据样本（只读内存干跑，绝不改动样本项目）',
          align: 'right',
          menuMinWidth: 200,
          searchable: samples.length > 8,
          value: sampleDialog,
          options: [
            { value: '', label: '样本：空依赖干跑' },
            ...samples.map((p) => ({ value: p.dir, label: '样本：' + p.name })),
          ],
          onChange: (val: string) => setSampleDialog(val),
        })
        : null,
      props.scope === 'project' && props.onConfirmReset != null && props.onToggleCompare != null && props.onSetAskReset != null
        ? h(UnitLibraryPresetActions, {
          preset: props.preset ?? null,
          presetBusy: props.presetBusy,
          compareOpen: props.compareOpen === true,
          onToggleCompare: props.onToggleCompare,
          currentKind: 'script',
          askReset: props.askReset === true,
          onSetAskReset: props.onSetAskReset,
          resetBusy: props.resetBusy,
          onConfirmReset: props.onConfirmReset,
        })
        : null,
      h('button', {
        type: 'button',
        className: 'sw-mini',
        title: '在右侧并排打开工作台助手新建专属会话，协助编写或迭代修改直出脚本',
        onClick: handleAiAssist,
      }, 'AI 生成代码'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: testing || hasLoadError,
        title: '纯内存干跑预览产物与日志，绝不覆盖正式产物、不修改板子状态',
        onClick: () => { void handleDryRun() },
      }, testing ? '试运行中…' : '试运行'),
    ),
    h('div', { className: 'sw-block-b' },
      hasLoadError
        ? h('div', { className: 'sw-instr-err', role: 'alert' }, '读取直出脚本失败：' + props.loadError)
        : h('div', { className: 'sw-script-ed' },
          props.externalUpdate != null
            ? h('div', { className: 'sw-script-syncbar', role: 'status' },
              h('span', { className: 'sw-script-synctxt' }, props.externalUpdate.label || '工作台助手已写入新版本脚本'),
              h('span', { className: 'sw-grow' }),
              h('button', {
                type: 'button',
                className: 'sw-mini pri',
                onClick: () => props.onAcceptExternal?.(),
              }, '载入最新脚本'),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                onClick: () => props.onKeepLocal?.(),
              }, '保留当前手改'),
            )
            : null,
          props.warning != null && props.warning.trim() !== ''
            ? h('div', { className: 'sw-warn', role: 'alert', style: { marginBottom: '8px' } }, props.warning)
            : null,
          props.scope === 'project' && props.compareOpen === true && props.onReloadPreset != null && props.onToggleCompare != null
            ? h(UnitLibraryPresetComparePanel, {
              open: true,
              currentKind: 'script',
              currentText: props.value,
              preset: props.preset ?? null,
              loading: props.presetBusy === true,
              error: props.presetError ?? '',
              onReload: props.onReloadPreset,
              onClose: props.onToggleCompare,
            })
            : null,
          h('textarea', {
            ref: taRef,
            className: 'sw-script-code',
            rows: props.rows ?? 12,
            spellCheck: false,
            value: props.value,
            'aria-label': '直出脚本代码',
            placeholder: '// 直接编写 JS 代码产出本节内容，或点击右上角「AI 生成代码」由工作台助手自动生成与调试\n// 可点标题旁「?」查看 ctx.deps / ctx.materials / ctx.vars / ctx.kit 用法',
            onInput: (e: { target: { value: string } }) => props.onChange(e.target.value),
            onKeyDown: handleKeyDown as unknown as (e: unknown) => void,
          }),
          testErr !== ''
            ? h('div', { className: 'sw-script-result is-err', role: 'alert' },
              h('div', { className: 'sw-script-reshead' },
                h('span', { className: 'sw-script-resbadge is-err' }, '试运行失败'),
                h('span', { className: 'sw-script-reserrmsg' }, testErr),
              ),
            )
            : null,
          testRes != null
            ? h('div', { className: 'sw-script-result ' + (testRes.ok ? 'is-ok' : 'is-err'), role: 'status' },
              h('div', { className: 'sw-script-reshead' },
                h('span', { className: 'sw-script-resbadge ' + (testRes.ok ? 'is-ok' : 'is-err') },
                  testRes.ok ? `试运行通过 · ${testRes.elapsedMs} ms` : `试运行失败 · ${testRes.elapsedMs} ms`),
                testRes.line != null
                  ? h('span', { className: 'sw-badge' }, `第 ${testRes.line} 行${testRes.column != null ? `:${testRes.column}` : ''}`)
                  : null,
                testRes.mainOutput != null
                  ? h('span', { className: 'sw-script-resmeta' }, `主产物 ${fmtBytesCompact(testRes.mainOutput.bytes)}`)
                  : null,
                testRes.products.length > 0
                  ? h('span', { className: 'sw-script-resmeta' }, `附加产物 ${testRes.products.length} 项`)
                  : null,
                h('span', { className: 'sw-grow' }),
                testRes.ok && testRes.mainOutput != null
                  ? h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    onClick: () => setPreviewExpanded((v) => !v),
                  }, previewExpanded ? '收起预览' : '展开预览')
                  : null,
              ),
              !testRes.ok && testRes.error
                ? h('div', { className: 'sw-script-reserrmsg' }, testRes.error)
                : null,
              testRes.logs.length > 0
                ? h('div', { className: 'sw-script-logs' },
                  h('div', { className: 'sw-script-subh' }, `调试日志（${testRes.logs.length} 条）`),
                  h('pre', { className: 'sw-script-pre is-log' }, testRes.logs.join('\n')),
                )
                : null,
              testRes.ok && testRes.mainOutput != null && previewExpanded
                ? h('div', { className: 'sw-script-preview' },
                  h('div', { className: 'sw-script-subh' },
                    `主产物预览：${testRes.mainOutput.rel}（${fmtBytesCompact(testRes.mainOutput.bytes)}${testRes.mainOutput.truncated ? '，已截断' : ''}）`),
                  h('pre', { className: 'sw-script-pre' }, testRes.mainOutput.preview),
                )
                : null,
              testRes.ok && testRes.products.length > 0
                ? h('div', { className: 'sw-script-prods' },
                  h('div', { className: 'sw-script-subh' }, `附加产物产出（${testRes.products.length} 项）`),
                  testRes.products.map((p) => h('div', { key: p.rel, className: 'sw-script-prodrow' },
                    h('span', { className: 'sw-badge' }, p.rel),
                    h('span', { className: 'sw-script-resmeta' }, fmtBytesCompact(p.bytes)),
                  )),
                )
                : null,
            )
            : null,
        ),
    ),
  )
}
