/**
 * 固定模板独立 A4 弹窗工作台（1:1 对齐封面管理 / 配套材料 `TemplateDocWorkbench` 体验）
 * 与外层表单紧凑摘要预览卡 `FixedTemplateVisualEditor`。
 *
 * 特点：
 *  - `createPortal(..., document.body)` 独立全尺寸 A4 弹窗与 Portal 防裁切 `+ 插入 ▾` 菜单；
 *  - 灰底工作台 + 居中 A4 白纸（自动加载 `loadEffectiveFormat` 生效文档格式 CSS 变量）；
 *  - `编辑 | 预览 | 源码` 三态、`实值 | 占位`、`适宽 | 整页` 缩放、50 步撤销/重做历史栈、`Ctrl+S` 应用、全屏偏好持久化与服务端变量校验条；
 *  - 底层严格输出标准章节 Markdown，绝不写入任何封面专有显式指令。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiPost } from './http.js'
import type { UnitTemplatePreviewResponse } from '../api.js'
import type { DocFormatRecord } from '../formatlib.js'
import { cssFontFamily, loadEffectiveFormat } from './doc-render.js'
import {
  analyzeFixedTplUsage,
  createDefaultHeadingBlock,
  createDefaultParagraphBlock,
  createDefaultTableBlock,
  insertTextAtCursor,
  serializeFixedTplBlocks,
  type FixedTplBlock,
} from './template-blocks.js'
import {
  FixedTemplateCanvas,
  renderFixedTemplatePaperPreview,
  type FixedTemplateCanvasHandle,
  type FixedTemplateEditorProps,
} from './template-visual-editor.js'

const MAXIMIZED_STORAGE_KEY = 'sw-ftpl-maximized'
const MAX_HISTORY_STEPS = 50
const A4_PAPER_WIDTH_PX = 794
const A4_PAPER_HEIGHT_PX = 1123

function readStoredMaximized(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(MAXIMIZED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function writeStoredMaximized(on: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(MAXIMIZED_STORAGE_KEY, on ? '1' : '0')
  } catch { /* ignore */ }
}

/** 独立 A4 弹窗工作台（通过 `createPortal(..., document.body)` 渲染）。 */
export function FixedTemplateWorkbenchModal(props: FixedTemplateEditorProps & {
  onApply: (next: string) => void
  onClose: () => void
}): unknown {
  const [history, setHistory] = useState<string[]>(() => [props.value])
  const [histIdx, setHistIdx] = useState<number>(0)
  const [mode, setMode] = useState<'edit' | 'preview' | 'source'>('edit')
  const [valueView, setValueView] = useState<'live' | 'placeholder'>('live')
  const [fitMode, setFitMode] = useState<'width' | 'page'>(() => (
    typeof window !== 'undefined' && window.innerWidth <= 600 ? 'width' : 'width'
  ))
  const [isMaximized, setIsMaximized] = useState<boolean>(() => readStoredMaximized())
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false)
  const [insertMenuPos, setInsertMenuPos] = useState<{ left: number; top: number } | null>(null)
  const [varSearch, setVarSearch] = useState('')
  const [withFallback, setWithFallback] = useState(false)
  const [docFormat, setDocFormat] = useState<DocFormatRecord | null>(null)
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 960, h: 720 })
  const [checkBusy, setCheckBusy] = useState(false)
  const [checkResult, setCheckResult] = useState<UnitTemplatePreviewResponse | null>(null)
  const [checkErr, setCheckErr] = useState('')
  const [checkExpanded, setCheckExpanded] = useState(false)

  const draft = history[histIdx] ?? ''
  const isDirty = draft !== props.value
  const canUndo = histIdx > 0
  const canRedo = histIdx < history.length - 1

  const canvasHandleRef = useRef<FixedTemplateCanvasHandle | null>(null)
  const sourceTaRef = useRef<HTMLTextAreaElement | null>(null)
  const insertBtnRef = useRef<HTMLButtonElement | null>(null)
  const insertPopRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const lastPushAtRef = useRef<number>(0)

  const stateRef = useRef({
    draft,
    isDirty,
    canUndo,
    canRedo,
    histIdx,
    history,
    insertMenuOpen: insertMenuPos != null,
    confirmCloseOpen,
    onApply: props.onApply,
    onClose: props.onClose,
  })
  stateRef.current = {
    draft,
    isDirty,
    canUndo,
    canRedo,
    histIdx,
    history,
    insertMenuOpen: insertMenuPos != null,
    confirmCloseOpen,
    onApply: props.onApply,
    onClose: props.onClose,
  }

  const pushDraft = (next: string): void => {
    const now = Date.now()
    const coalesce = now - lastPushAtRef.current < 320
    lastPushAtRef.current = now
    setHistory((prev) => {
      const curIdx = stateRef.current.histIdx
      const curVal = prev[curIdx] ?? ''
      if (next === curVal) return prev
      const truncated = prev.slice(0, curIdx + 1)
      if (coalesce && truncated.length > 1 && Math.abs(next.length - curVal.length) <= 2) {
        const replaced = truncated.slice()
        replaced[replaced.length - 1] = next
        return replaced
      }
      truncated.push(next)
      if (truncated.length > MAX_HISTORY_STEPS) {
        const excess = truncated.length - MAX_HISTORY_STEPS
        setHistIdx(truncated.length - 1 - excess)
        return truncated.slice(excess)
      }
      setHistIdx(truncated.length - 1)
      return truncated
    })
  }

  const doUndo = (): void => {
    setHistIdx((idx) => (idx > 0 ? idx - 1 : idx))
  }

  const doRedo = (): void => {
    setHistIdx((idx) => (idx < stateRef.current.history.length - 1 ? idx + 1 : idx))
  }

  const requestClose = (): void => {
    if (!stateRef.current.isDirty) {
      stateRef.current.onClose()
      return
    }
    setConfirmCloseOpen(true)
  }

  // 加载项目当前生效格式（字体/字号/行距/表头底纹）应用到 A4 白纸
  useEffect(() => {
    let alive = true
    const dir = (props.dialog ?? '').trim()
    if (dir === '') return
    void loadEffectiveFormat(dir).then((f) => {
      if (alive) setDocFormat(f)
    })
    return () => { alive = false }
  }, [props.dialog])

  // 监测工作台尺寸用于「适宽 / 整页」平滑缩放
  useEffect(() => {
    const el = stageRef.current
    if (el == null) return
    const measure = (): void => {
      setStageSize({ w: el.clientWidth || 960, h: el.clientHeight || 720 })
    }
    measure()
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure)
      ro.observe(el)
      return () => ro.disconnect()
    }
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [isMaximized, mode])

  // 弹窗全局快捷键：Ctrl/Cmd+S 应用、Ctrl/Cmd+Z 撤销、Ctrl/Cmd+Shift+Z / Ctrl+Y 重做、Esc 安全关闭
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (mod && key === 's') {
        e.preventDefault()
        e.stopPropagation()
        stateRef.current.onApply(stateRef.current.draft)
        return
      }
      if (mod && key === 'z') {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) doRedo()
        else doUndo()
        return
      }
      if (mod && key === 'y') {
        e.preventDefault()
        e.stopPropagation()
        doRedo()
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (stateRef.current.insertMenuOpen) {
          setInsertMenuPos(null)
        } else if (stateRef.current.confirmCloseOpen) {
          setConfirmCloseOpen(false)
        } else {
          requestClose()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // 点击外部或窗口尺寸变化关闭 Portal「+ 插入 ▾」菜单
  useEffect(() => {
    if (insertMenuPos == null) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target
      if (t instanceof Node && (insertPopRef.current?.contains(t) || insertBtnRef.current?.contains(t))) return
      setInsertMenuPos(null)
    }
    const onResize = (): void => setInsertMenuPos(null)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('resize', onResize)
    }
  }, [insertMenuPos != null])

  const usage = useMemo(() => analyzeFixedTplUsage(draft, props.vars), [draft, props.vars])

  const filteredVars = useMemo(() => {
    const kw = varSearch.trim().toLowerCase()
    if (kw === '') return props.vars
    return props.vars.filter((v) =>
      v.key.toLowerCase().includes(kw)
      || (v.label || '').toLowerCase().includes(kw)
      || (v.currentValue || '').toLowerCase().includes(kw),
    )
  }, [props.vars, varSearch])

  const openInsertMenu = (focusSearch = false): void => {
    const btn = insertBtnRef.current
    if (btn == null || typeof window === 'undefined') {
      setInsertMenuPos({ left: 24, top: 108 })
    } else {
      const rect = btn.getBoundingClientRect()
      const menuW = Math.min(368, Math.max(260, window.innerWidth - 24))
      const menuH = 420
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - menuW - 12))
      const belowTop = rect.bottom + 6
      const top = belowTop + menuH > window.innerHeight - 12
        ? Math.max(12, Math.min(rect.top - menuH - 6, window.innerHeight - menuH - 12))
        : belowTop
      setInsertMenuPos({ left, top })
    }
    if (focusSearch) {
      setTimeout(() => {
        try { searchInputRef.current?.focus({ preventScroll: true }) } catch { /* ignore */ }
      }, 0)
    }
  }

  const toggleInsertMenu = (): void => {
    if (insertMenuPos != null) setInsertMenuPos(null)
    else openInsertMenu(false)
  }

  const insertTokenFromToolbar = (token: string): void => {
    if (mode === 'source') {
      const ta = sourceTaRef.current
      const s = ta != null && typeof ta.selectionStart === 'number' ? ta.selectionStart : draft.length
      const e = ta != null && typeof ta.selectionEnd === 'number' ? ta.selectionEnd : s
      const ins = insertTextAtCursor(draft, s, e, token)
      pushDraft(ins.text)
      setTimeout(() => {
        try { ta?.focus({ preventScroll: true }); ta?.setSelectionRange(ins.caret, ins.caret) } catch { /* ignore */ }
      }, 0)
    } else {
      if (mode !== 'edit') setMode('edit')
      canvasHandleRef.current?.insertToken(token)
    }
    setInsertMenuPos(null)
  }

  const insertBlockFromToolbar = (block: FixedTplBlock): void => {
    if (mode === 'source') {
      const snippet = serializeFixedTplBlocks([block])
      const ta = sourceTaRef.current
      const s = ta != null && typeof ta.selectionStart === 'number' ? ta.selectionStart : draft.length
      const e = ta != null && typeof ta.selectionEnd === 'number' ? ta.selectionEnd : s
      const prefix = s > 0 && draft[s - 1] !== '\n' ? '\n\n' : ''
      const suffix = e < draft.length && draft[e] !== '\n' ? '\n\n' : ''
      const ins = insertTextAtCursor(draft, s, e, prefix + snippet + suffix)
      pushDraft(ins.text)
    } else {
      if (mode !== 'edit') setMode('edit')
      canvasHandleRef.current?.insertBlock(block)
    }
    setInsertMenuPos(null)
  }

  const runServerValidate = async (): Promise<void> => {
    if (checkBusy) return
    setCheckBusy(true)
    setCheckErr('')
    try {
      const payload: Record<string, unknown> = { text: draft }
      if (props.dialog != null && props.dialog !== '') {
        payload.dialog = props.dialog
        if (props.unitId != null && props.unitId !== '') payload.id = props.unitId
      } else if (props.scenarioDir != null && props.scenarioDir !== '') {
        payload.dir = props.scenarioDir
      }
      const j = await apiPost<UnitTemplatePreviewResponse & { error?: string }>(API + '/unit/template/preview', payload)
      setCheckResult({
        ok: j.ok === true,
        text: typeof j.text === 'string' ? j.text : '',
        used: Array.isArray(j.used) ? j.used : [],
        missing: Array.isArray(j.missing) ? j.missing : [],
        ...(Array.isArray(j.aiSlots) ? { aiSlots: j.aiSlots } : {}),
        ...(typeof j.error === 'string' && j.error !== '' ? { error: j.error } : {}),
      })
      setCheckExpanded(false)
    } catch (e: unknown) {
      setCheckErr(e instanceof Error ? e.message : String(e))
    } finally {
      setCheckBusy(false)
    }
  }

  const toggleMaximize = (): void => {
    setIsMaximized((prev) => {
      const next = !prev
      writeStoredMaximized(next)
      return next
    })
  }

  // 计算 A4 白纸缩放比例（小屏自然 100% 宽度不缩放，桌面端支持「适宽」与「整页」）
  const isNarrowViewport = typeof window !== 'undefined' && window.innerWidth <= 600
  const paperScale = useMemo(() => {
    if (isNarrowViewport) return 1
    const availW = Math.max(320, stageSize.w - 48)
    const availH = Math.max(320, stageSize.h - 48)
    const widthScale = Math.min(1.08, availW / A4_PAPER_WIDTH_PX)
    if (fitMode === 'page') {
      const pageScale = Math.min(availW / A4_PAPER_WIDTH_PX, availH / A4_PAPER_HEIGHT_PX)
      return Math.max(0.55, Math.min(1, pageScale))
    }
    return Math.max(0.6, widthScale)
  }, [fitMode, stageSize.w, stageSize.h, isNarrowViewport])

  // 将生效格式预设应用到 A4 白纸 CSS 变量
  const paperFormatStyle = useMemo<Record<string, string>>(() => {
    if (docFormat == null) return {}
    const out: Record<string, string> = {}
    const bodyFont = cssFontFamily(docFormat.body.font, docFormat.body.westFont ?? 'Times New Roman')
    if (bodyFont != null) out['--sw-ftpl-font'] = bodyFont
    if (Number.isFinite(docFormat.body.size) && docFormat.body.size > 0) {
      out['--sw-ftpl-size'] = String(docFormat.body.size) + 'pt'
    }
    if (docFormat.body.lineSpacing != null && docFormat.body.lineSpacing > 0) {
      out['--sw-ftpl-lh'] = String(Math.max(1.2, Math.min(2.4, docFormat.body.lineSpacing)))
    }
    if (docFormat.table?.headerBg != null && docFormat.table.headerBg !== '' && docFormat.table.headerBg !== 'none') {
      out['--sw-ftpl-th-bg'] = docFormat.table.headerBg.startsWith('#') ? docFormat.table.headerBg : '#' + docFormat.table.headerBg
    }
    const tblFont = docFormat.table?.font ? cssFontFamily(docFormat.table.font, docFormat.table.westFont ?? 'Times New Roman') : undefined
    if (tblFont != null) out['--sw-ftpl-tbl-font'] = tblFont
    if (docFormat.table?.size != null && docFormat.table.size > 0) {
      out['--sw-ftpl-tbl-size'] = String(docFormat.table.size) + 'pt'
    }
    return out
  }, [docFormat])

  const checkIssues = useMemo(() => {
    const out: string[] = []
    if (checkErr !== '') out.push('校验请求失败：' + checkErr)
    if (checkResult?.error != null && checkResult.error !== '') out.push('模板语法错误：' + checkResult.error)
    if (checkResult != null && checkResult.missing.length > 0) {
      out.push('缺失变量（运行时会阻塞）：' + checkResult.missing.join('、'))
    }
    return out
  }, [checkErr, checkResult])

  const insertPopPortal = insertMenuPos != null && typeof document !== 'undefined'
    ? createPortal(
      h('div', {
        ref: insertPopRef,
        className: 'sw-ftpl-popmenu',
        style: { left: String(insertMenuPos.left) + 'px', top: String(insertMenuPos.top) + 'px' },
        onMouseDown: (e: MouseEvent) => e.stopPropagation(),
      },
        h('div', { className: 'sw-ftpl-inssec' },
          h('div', { className: 'sw-ftpl-institle' }, '内容块'),
          h('div', { className: 'sw-ftpl-insgrid' },
            h('button', {
              type: 'button',
              className: 'sw-ftpl-insitem',
              onClick: () => insertBlockFromToolbar(createDefaultParagraphBlock('')),
            }, '段落'),
            h('button', {
              type: 'button',
              className: 'sw-ftpl-insitem',
              onClick: () => insertBlockFromToolbar(createDefaultHeadingBlock(3, '小节标题')),
            }, '小节标题'),
            h('button', {
              type: 'button',
              className: 'sw-ftpl-insitem',
              onClick: () => insertBlockFromToolbar(createDefaultTableBlock()),
            }, '可视化表格（3×3）'),
            h('button', {
              type: 'button',
              className: 'sw-ftpl-insitem is-ai',
              onClick: () => {
                setInsertMenuPos(null)
                if (mode === 'source') {
                  insertTokenFromToolbar('{{ai:核心内容|结合项目背景撰写要点}}')
                } else {
                  if (mode !== 'edit') setMode('edit')
                  canvasHandleRef.current?.openAiModal(true)
                }
              },
            }, '✨ AI 生成块'),
          ),
        ),
        h('div', { className: 'sw-ftpl-inssec' },
          h('div', { className: 'sw-ftpl-institle' }, '行内 / 单元格 AI 槽位'),
          h('button', {
            type: 'button',
            className: 'sw-ftpl-insfull is-ai',
            onClick: () => {
              setInsertMenuPos(null)
              if (mode === 'source') {
                insertTokenFromToolbar('{{ai:说明|结合项目背景简述要点}}')
              } else {
                if (mode !== 'edit') setMode('edit')
                canvasHandleRef.current?.openAiModal(false)
              }
            },
          }, '✨ 插入行内 / 表格单元格 AI 槽位…'),
        ),
        h('div', { className: 'sw-ftpl-inssec' },
          h('div', { className: 'sw-ftpl-institle' }, '插入字段变量'),
          h('div', { className: 'sw-ftpl-varsearch' },
            h('input', {
              ref: searchInputRef,
              type: 'text',
              className: 'sw-input',
              'aria-label': '搜索字段变量',
              placeholder: '搜索中文名或变量键…',
              value: varSearch,
              onInput: (e: { target: HTMLInputElement }) => setVarSearch(e.target.value),
            }),
            h('label', {
              className: 'sw-fdm-check sw-ftpl-fbchk',
              title: '勾选后插入 {{key|【待确认】}}，该变量未填时不阻塞运行',
            },
              h('input', {
                type: 'checkbox',
                checked: withFallback,
                onChange: (e: { target: { checked: boolean } }) => setWithFallback(e.target.checked),
              }),
              h('span', null, '未填时显示【待确认】'),
            ),
          ),
          h('div', { className: 'sw-ftpl-varlist' },
            ...(filteredVars.length === 0
              ? [h('div', { key: 'none', className: 'sw-dim', style: { padding: '6px 8px', fontSize: '12px' } }, '未找到匹配变量')]
              : filteredVars.map((v) => h('button', {
                key: v.key,
                type: 'button',
                className: 'sw-ftpl-varrow',
                title: `${v.label || v.key}（{{${v.key}}}）\n当前取值：${v.currentValue !== '' ? v.currentValue : '（未填写）'}`,
                onClick: () => insertTokenFromToolbar(withFallback ? '{{' + v.key + '|【待确认】}}' : '{{' + v.key + '}}'),
              },
                h('span', { className: 'sw-ftpl-varlbl' }, v.label || v.key),
                h('code', { className: 'sw-ftpl-varkey' }, '{{' + v.key + '}}'),
                v.currentValue !== ''
                  ? h('span', { className: 'sw-ftpl-varval' }, v.currentValue)
                  : h('span', { className: 'sw-ftpl-varval is-empty' }, '未填'),
              ))),
          ),
        ),
      ),
      document.body,
    )
    : null

  if (typeof document === 'undefined') return null

  return createPortal(
    h('div', {
      className: 'sw-ftpl-modal-backdrop',
      onMouseDown: (e: MouseEvent) => {
        if (e.target === e.currentTarget) requestClose()
      },
    },
      h('div', {
        className: 'sw-ftpl-modal' + (isMaximized ? ' is-max' : ''),
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': props.modalTitle || '固定模板可视化编辑器',
      },
        // 一级标题栏（对齐 TemplateDocWorkbench）
        h('div', { className: 'sw-ftpl-mhd' },
          h('div', { className: 'sw-ftpl-mhd-l' },
            h('strong', { className: 'sw-ftpl-mtitle' }, props.modalTitle || '固定模板可视化编辑器'),
            props.sourceLabel != null && props.sourceLabel !== ''
              ? h('span', { className: 'sw-badge' }, props.sourceLabel)
              : null,
            h('span', { className: 'sw-ftpl-dirtystat' + (isDirty ? ' is-dirty' : '') }, isDirty ? '有未应用改动' : '已同步'),
          ),
          h('div', { className: 'sw-ftpl-mhd-r' },
            usage.missingVars.length > 0
              ? h('span', {
                className: 'sw-ftpl-missbadge',
                title: '缺失变量：' + usage.missingVars.join('、'),
              }, '缺值：' + usage.missingVars.slice(0, 2).join('、') + (usage.missingVars.length > 2 ? '…' : ''))
              : null,
            !isNarrowViewport
              ? h('button', {
                type: 'button',
                className: 'sw-twb-maxbtn' + (isMaximized ? ' on' : ''),
                title: isMaximized ? '还原窗口大小' : '全屏放大',
                'aria-label': isMaximized ? '还原窗口大小' : '全屏放大',
                'aria-pressed': isMaximized,
                onClick: toggleMaximize,
              },
                isMaximized
                  ? h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                    h('path', { d: 'M6 2.5V6H2.5' }),
                    h('path', { d: 'M10 13.5V10h3.5' }),
                    h('path', { d: 'M13.5 6H10V2.5' }),
                    h('path', { d: 'M2.5 10H6v3.5' }),
                  )
                  : h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                    h('path', { d: 'M2.5 6V2.5H6' }),
                    h('path', { d: 'M13.5 10v3.5H10' }),
                    h('path', { d: 'M10 2.5h3.5V6' }),
                    h('path', { d: 'M6 13.5H2.5V10' }),
                  ),
              )
              : null,
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: requestClose,
            }, '取消'),
            h('button', {
              type: 'button',
              className: 'sw-mini pri',
              title: '应用当前编辑内容到表单（Ctrl+S）',
              onClick: () => props.onApply(draft),
            }, '完成并应用'),
            h('button', {
              type: 'button',
              className: 'sw-ftpl-xbtn',
              'aria-label': '关闭',
              title: '关闭（Esc）',
              onClick: requestClose,
            }, '×'),
          ),
        ),

        // 未应用修改防误关确认条
        confirmCloseOpen
          ? h('div', { className: 'sw-ftpl-confirmbar', role: 'alert' },
            h('span', null, '有未应用的修改，关闭前是否应用到当前节点？'),
            h('span', { className: 'sw-grow' }),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => setConfirmCloseOpen(false),
            }, '继续编辑'),
            h('button', {
              type: 'button',
              className: 'sw-mini danger',
              onClick: () => props.onClose(),
            }, '放弃改动'),
            h('button', {
              type: 'button',
              className: 'sw-mini pri',
              onClick: () => props.onApply(draft),
            }, '应用并关闭'),
          )
          : null,

        // 二级画布工具栏
        h('div', { className: 'sw-ftpl-msub' },
          h('div', { className: 'sw-ftpl-msub-l' },
            h('div', { className: 'sw-seg', role: 'tablist', 'aria-label': '工作台视图' },
              h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': mode === 'edit',
                className: mode === 'edit' ? 'on' : '',
                onClick: () => setMode('edit'),
              }, '编辑'),
              h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': mode === 'preview',
                className: mode === 'preview' ? 'on' : '',
                onClick: () => setMode('preview'),
              }, '预览'),
              h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': mode === 'source',
                className: mode === 'source' ? 'on' : '',
                onClick: () => setMode('source'),
              }, '源码'),
            ),
            mode !== 'source'
              ? h('div', { className: 'sw-seg', role: 'group', 'aria-label': '字段显示方式' },
                h('button', {
                  type: 'button',
                  className: valueView === 'live' ? 'on' : '',
                  onClick: () => setValueView('live'),
                }, '实值'),
                h('button', {
                  type: 'button',
                  className: valueView === 'placeholder' ? 'on' : '',
                  onClick: () => setValueView('placeholder'),
                }, '占位'),
              )
              : null,
            mode !== 'preview'
              ? h('button', {
                ref: insertBtnRef,
                type: 'button',
                className: 'sw-mini' + (insertMenuPos != null ? ' on' : ''),
                'aria-expanded': insertMenuPos != null,
                title: '插入内容块、表单字段变量或 AI 槽位',
                onMouseDown: (e: MouseEvent) => e.preventDefault(),
                onClick: toggleInsertMenu,
              }, '+ 插入 ▾')
              : null,
            mode !== 'source' && !isNarrowViewport
              ? h('div', { className: 'sw-seg', role: 'group', 'aria-label': '纸面缩放' },
                h('button', {
                  type: 'button',
                  className: fitMode === 'width' ? 'on' : '',
                  onClick: () => setFitMode('width'),
                }, '适宽'),
                h('button', {
                  type: 'button',
                  className: fitMode === 'page' ? 'on' : '',
                  onClick: () => setFitMode('page'),
                }, '整页'),
              )
              : null,
          ),
          h('div', { className: 'sw-ftpl-msub-r' },
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: !canUndo,
              title: '撤销（Ctrl+Z）',
              onClick: doUndo,
            }, '撤销'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: !canRedo,
              title: '重做（Ctrl+Shift+Z / Ctrl+Y）',
              onClick: doRedo,
            }, '重做'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: checkBusy,
              title: '调用服务端接口核验变量与模板语法',
              onClick: () => { void runServerValidate() },
            }, checkBusy ? '校验中…' : '校验变量'),
          ),
        ),

        // 服务端变量校验结果状态条（对齐 .sw-twb-warnbar）
        checkResult != null || checkErr !== ''
          ? (checkIssues.length > 0
            ? h('div', { className: 'sw-twb-warnbar sw-ftpl-checkbar' + (checkExpanded ? ' is-open' : ''), role: 'status' },
              h('div', {
                className: 'sw-twb-warnbar-h' + (checkIssues.length > 1 ? ' clickable' : ''),
                onClick: () => { if (checkIssues.length > 1) setCheckExpanded((v) => !v) },
              },
                h('span', { className: 'sw-twb-warnbar-sum' }, checkIssues[0]),
                checkIssues.length > 1
                  ? h('button', {
                    type: 'button',
                    className: 'sw-twb-warnbar-tog',
                    onClick: (e: MouseEvent) => { e.stopPropagation(); setCheckExpanded((v) => !v) },
                  }, checkExpanded ? '收起' : `展开（${String(checkIssues.length)}）`)
                  : null,
                h('button', {
                  type: 'button',
                  className: 'sw-twb-warnbar-tog',
                  onClick: (e: MouseEvent) => { e.stopPropagation(); setCheckResult(null); setCheckErr('') },
                }, '关闭'),
              ),
              checkExpanded
                ? h('div', { className: 'sw-twb-warnbar-b' },
                  ...checkIssues.map((msg, i) => h('div', { key: i, className: 'sw-twb-warnbar-item' }, '· ' + msg)),
                )
                : null,
            )
            : h('div', { className: 'sw-ftpl-okbar', role: 'status' },
              h('span', null,
                '校验通过（已替换 ' + String(checkResult?.used.length ?? 0) + ' 个变量'
                  + ((checkResult?.aiSlots?.length ?? 0) > 0
                    ? `，含 ${String(checkResult?.aiSlots?.length ?? 0)} 个 AI 槽位`
                    : '')
                  + '）',
              ),
              h('button', {
                type: 'button',
                className: 'sw-ftpl-okbar-close',
                'aria-label': '关闭校验提示',
                onClick: () => setCheckResult(null),
              }, '×'),
            ))
          : null,

        // 中央灰底工作台 + A4 白纸画布 / 源码编辑区
        mode === 'source'
          ? h('div', { className: 'sw-ftpl-srcwrap' },
            h('textarea', {
              ref: sourceTaRef,
              className: 'sw-tpl-ta sw-ftpl-src-ta',
              'aria-label': '固定模板正文',
              value: draft,
              spellCheck: false,
              placeholder: props.placeholder ?? '输入标准章节 Markdown 正文，支持 {{project.name}} 与 {{ai:槽位名|写作指引}}…',
              onInput: (e: { target: HTMLTextAreaElement }) => pushDraft(e.target.value),
            }),
          )
          : h('div', { ref: stageRef, className: 'sw-ftpl-stage' },
            h('div', {
              className: 'sw-ftpl-paper-zoom',
              style: !isNarrowViewport && paperScale !== 1
                ? {
                    width: String(Math.round(A4_PAPER_WIDTH_PX * paperScale)) + 'px',
                    minHeight: String(Math.round(A4_PAPER_HEIGHT_PX * paperScale)) + 'px',
                  }
                : undefined,
            },
              h('div', {
                className: 'sw-ftpl-paper' + (mode === 'preview' ? ' is-preview' : ''),
                style: {
                  ...paperFormatStyle,
                  ...(!isNarrowViewport && paperScale !== 1
                    ? { transform: `scale(${paperScale.toFixed(4)})`, transformOrigin: 'top left' }
                    : {}),
                },
              },
                mode === 'edit'
                  ? h(FixedTemplateCanvas, {
                    value: draft,
                    onChange: pushDraft,
                    vars: props.vars,
                    valueView,
                    handleRef: (hdl) => { canvasHandleRef.current = hdl },
                    onRequestInsertVar: () => openInsertMenu(true),
                  })
                  : renderFixedTemplatePaperPreview(draft, props.vars, valueView),
              ),
            ),
          ),
      ),
      insertPopPortal,
    ),
    document.body,
  )
}

/**
 * 固定模板外层表单入口（被 `ui-shared.ts` 的 `TemplateEditor` 直接委托）：
 * 展示紧凑清爽的摘要预览卡片，点击卡片或「打开可视化编辑器」弹出独立 A4 工作台。
 */
export function FixedTemplateVisualEditor(props: FixedTemplateEditorProps): unknown {
  const [modalOpen, setModalOpen] = useState(false)
  const usage = useMemo(() => analyzeFixedTplUsage(props.value, props.vars), [props.value, props.vars])
  const isEmpty = props.value.trim() === ''

  return h('div', { className: 'sw-tpl sw-ftpl' },
    props.warning != null && props.warning !== ''
      ? h('div', { className: 'sw-warn', role: 'alert' }, props.warning)
      : null,
    h('div', { className: 'sw-ftpl-card' },
      h('div', { className: 'sw-ftpl-card-h' },
        h('div', { className: 'sw-ftpl-card-hl' },
          props.sourceLabel != null && props.sourceLabel !== ''
            ? h('span', { className: 'sw-badge' }, props.sourceLabel)
            : null,
          h('span', { className: 'sw-ftpl-stat' },
            `变量 ${String(usage.usedVars.length)}`
              + (usage.aiSlotCount > 0 ? ` · ✨ AI ${String(usage.aiSlotCount)}` : ''),
          ),
          usage.missingVars.length > 0
            ? h('span', {
              className: 'sw-ftpl-missbadge',
              title: '以下引用变量未填且无兜底值：' + usage.missingVars.join('、'),
            }, '缺值：' + usage.missingVars.slice(0, 3).join('、') + (usage.missingVars.length > 3 ? '…' : ''))
            : null,
        ),
        h('div', { className: 'sw-ftpl-card-hr' },
          props.onReset != null
            ? h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: props.resetBusy === true,
              title: '删除本项目的模板覆盖文件，恢复继承节点库模板',
              onClick: props.onReset,
            }, props.resetBusy === true ? '恢复中…' : '恢复节点库模板')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-mini pri',
            onClick: () => setModalOpen(true),
          }, '打开可视化编辑器'),
        ),
      ),
      h('div', {
        className: 'sw-ftpl-card-body' + (isEmpty ? ' is-empty' : ''),
        role: 'button',
        tabIndex: 0,
        title: '点击打开独立 A4 可视化工作台',
        onClick: () => setModalOpen(true),
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setModalOpen(true)
          }
        },
      },
        isEmpty
          ? h('div', { className: 'sw-ftpl-card-empty' }, '尚未配置固定模板正文，点击打开 A4 可视化编辑器')
          : renderFixedTemplatePaperPreview(props.value, props.vars, 'live'),
        !isEmpty ? h('div', { className: 'sw-ftpl-card-fade', 'aria-hidden': 'true' }) : null,
      ),
    ),
    modalOpen
      ? h(FixedTemplateWorkbenchModal, {
        ...props,
        onApply: (next: string) => {
          props.onChange(next)
          setModalOpen(false)
        },
        onClose: () => setModalOpen(false),
      })
      : null,
  )
}
