/**
 * 固定模板独立 A4 弹窗工作台（挂载于全站标准 `<Sheet>` 壳层，复用 `.sw-sheet-artedit` 全屏安全区与右侧并排自适应）
 * 与外层表单紧凑摘要预览卡 `FixedTemplateVisualEditor`。
 *
 * 特点：
 *  - 标准 `<Sheet>` 壳层 + `<ConfirmDialog>` 未保存防误关确认 + Portal 防裁切 `+ 插入 ▾` 菜单；
 *  - 统一双态 `[浏览 | 编辑]` 所见即所得 A4 白纸画布（自动加载 `loadEffectiveFormat` 生效文档格式 CSS 变量）；
 *  - 直接复用 `workbench-history.ts` 撤销/重做栈与 `editor-shortcuts.ts` 物理键快捷键；
 *  - 底层严格输出标准章节 Markdown，绝不写入任何封面专有显式指令。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiPost } from './http.js'
import type { UnitTemplatePreviewResponse } from '../api.js'
import type { DocFormatRecord } from '../formatlib.js'
import { cssFontFamily, loadEffectiveFormat } from './doc-render.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import {
  createTemplateHistory,
  pushTemplateHistory,
  redoTemplateHistory,
  undoTemplateHistory,
  type TemplateUndoHistory,
} from './workbench-history.js'
import { ConfirmDialog, Sheet, getActiveImDockWidth, useMobileNarrow } from './ui-shared-base.js'
import {
  analyzeFixedTplUsage,
  createDefaultHeadingBlock,
  createDefaultParagraphBlock,
  createDefaultTableBlock,
  type FixedTplBlock,
} from './template-blocks.js'
import {
  FixedTemplateCanvas,
  renderFixedTemplatePaperPreview,
  type FixedTemplateCanvasHandle,
  type FixedTemplateEditorProps,
} from './template-visual-editor.js'

const A4_PAPER_WIDTH_PX = 794
const A4_PAPER_HEIGHT_PX = 1123

function aiSparkIconSvg(): unknown {
  return h('svg', {
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    style: { flex: 'none', verticalAlign: '-2px', marginRight: '4px' },
  },
    h('path', { d: 'M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6 8 2.2Z' }),
  )
}

/** 固定模板独立 A4 弹窗工作台（统一基于全站标准 `<Sheet>` 壳层）。 */
export function FixedTemplateWorkbenchModal(props: FixedTemplateEditorProps & {
  onApply: (next: string) => void
  onClose: () => void
}): unknown {
  const [hist, setHist] = useState<TemplateUndoHistory>(() => createTemplateHistory(props.value))
  const [mode, setMode] = useState<'view' | 'edit'>('edit')
  const [valueView, setValueView] = useState<'live' | 'placeholder'>('live')
  const [fitMode, setFitMode] = useState<'width' | 'page'>('width')
  const isMobile = useMobileNarrow(600)
  const [fullscreen, setFullscreen] = useState(false)
  const isFullscreen = !isMobile && fullscreen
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

  const draft = hist.present
  const isDirty = draft !== props.value
  const canUndo = hist.past.length > 0
  const canRedo = hist.future.length > 0

  const canvasHandleRef = useRef<FixedTemplateCanvasHandle | null>(null)
  const insertBtnRef = useRef<HTMLButtonElement | null>(null)
  const insertPopRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)

  const stateRef = useRef({
    draft,
    isDirty,
    isFullscreen,
    insertMenuOpen: insertMenuPos != null,
    confirmCloseOpen,
    onApply: props.onApply,
    onClose: props.onClose,
  })
  stateRef.current = {
    draft,
    isDirty,
    isFullscreen,
    insertMenuOpen: insertMenuPos != null,
    confirmCloseOpen,
    onApply: props.onApply,
    onClose: props.onClose,
  }

  const pushDraft = (next: string): void => {
    setHist((prev) => pushTemplateHistory(prev, next))
  }

  const doUndo = (): void => {
    setHist((prev) => undoTemplateHistory(prev))
  }

  const doRedo = (): void => {
    setHist((prev) => redoTemplateHistory(prev))
  }

  const requestClose = (): void => {
    if (!stateRef.current.isDirty) {
      stateRef.current.onClose()
      return
    }
    setConfirmCloseOpen(true)
  }

  const handleEscape = (): void => {
    if (stateRef.current.confirmCloseOpen) return
    if (stateRef.current.insertMenuOpen) {
      setInsertMenuPos(null)
      return
    }
    if (stateRef.current.isFullscreen) {
      setFullscreen(false)
      return
    }
    requestClose()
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
  }, [isFullscreen, mode])

  // 弹窗快捷键：统一复用 editor-shortcuts.ts（Ctrl/Cmd+S 应用、Ctrl/Cmd+Z 撤销、Ctrl/Cmd+Shift+Z / Ctrl+Y 重做）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!isModKey(e)) return
      const key = shortcutKeyOf(e)
      if (key === 's') {
        e.preventDefault()
        e.stopPropagation()
        stateRef.current.onApply(stateRef.current.draft)
        return
      }
      if (key === 'z') {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) doRedo()
        else doUndo()
        return
      }
      if (key === 'y') {
        e.preventDefault()
        e.stopPropagation()
        doRedo()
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
      const availW = Math.max(320, window.innerWidth - getActiveImDockWidth())
      const menuW = Math.min(368, Math.max(260, availW - 24))
      const menuH = 420
      const left = Math.max(12, Math.min(rect.left, availW - menuW - 12))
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
    if (mode !== 'edit') setMode('edit')
    canvasHandleRef.current?.insertToken(token)
    setInsertMenuPos(null)
  }

  const insertBlockFromToolbar = (block: FixedTplBlock): void => {
    if (mode !== 'edit') setMode('edit')
    canvasHandleRef.current?.insertBlock(block)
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

  // 计算 A4 白纸缩放比例（小屏自然 100% 宽度不缩放，桌面端支持「适宽」与「整页」）
  const paperScale = useMemo(() => {
    if (isMobile) return 1
    const availW = Math.max(320, stageSize.w - 48)
    const availH = Math.max(320, stageSize.h - 48)
    const widthScale = Math.min(1.08, availW / A4_PAPER_WIDTH_PX)
    if (fitMode === 'page') {
      const pageScale = Math.min(availW / A4_PAPER_WIDTH_PX, availH / A4_PAPER_HEIGHT_PX)
      return Math.max(0.55, Math.min(1, pageScale))
    }
    return Math.max(0.6, widthScale)
  }, [fitMode, stageSize.w, stageSize.h, isMobile])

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
                if (mode !== 'edit') setMode('edit')
                canvasHandleRef.current?.openAiModal(true)
              },
            }, aiSparkIconSvg(), 'AI 生成块'),
          ),
        ),
        h('div', { className: 'sw-ftpl-inssec' },
          h('div', { className: 'sw-ftpl-institle' }, '行内 / 单元格 AI 槽位'),
          h('button', {
            type: 'button',
            className: 'sw-ftpl-insfull is-ai',
            onClick: () => {
              setInsertMenuPos(null)
              if (mode !== 'edit') setMode('edit')
              canvasHandleRef.current?.openAiModal(false)
            },
          }, aiSparkIconSvg(), '插入行内 / 表格单元格 AI 槽位…'),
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

  const headLeft = h('div', { className: 'sw-ftpl-headl' },
    props.sourceLabel != null && props.sourceLabel !== ''
      ? h('span', { className: 'sw-badge' }, props.sourceLabel)
      : null,
    h('span', { className: 'sw-ftpl-dirtystat' + (isDirty ? ' is-dirty' : '') }, isDirty ? '有未应用改动' : '已同步'),
    usage.missingVars.length > 0
      ? h('span', {
        className: 'sw-ftpl-missbadge',
        title: '缺失变量：' + usage.missingVars.join('、'),
      }, '缺值：' + usage.missingVars.slice(0, 2).join('、') + (usage.missingVars.length > 2 ? '…' : ''))
      : null,
  )

  const headAction = h('div', { className: 'sw-edhead-acts' },
    h('div', { className: 'sw-edseg', role: 'tablist', 'aria-label': '工作台视图' },
      h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': mode === 'view',
        className: 'sw-edseg-b' + (mode === 'view' ? ' on' : ''),
        onClick: () => { setInsertMenuPos(null); setMode('view') },
      }, '浏览'),
      h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': mode === 'edit',
        className: 'sw-edseg-b' + (mode === 'edit' ? ' on' : ''),
        onClick: () => setMode('edit'),
      }, '编辑'),
    ),
    !isMobile
      ? h('button', {
        type: 'button',
        className: 'sw-imp-fsbtn' + (isFullscreen ? ' on' : ''),
        title: isFullscreen ? '退出全屏 (Esc)' : '全屏放大',
        'aria-label': isFullscreen ? '退出全屏 (Esc)' : '全屏放大',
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
  )

  return h('div', { className: 'sw-ftpl-host' },
    h(Sheet, {
      title: props.modalTitle || '固定模板可视化编辑器',
      wide: true,
      className: 'sw-sheet-artedit sw-ftpl-sheet' + (isFullscreen ? ' is-fullscreen' : ''),
      wrapClassName: 'sw-artedit-fullwrap sw-artedit-over' + (isFullscreen ? ' is-fullscreen' : ''),
      onClose: requestClose,
      onEscape: handleEscape,
      headLeft,
      headAction,
    },
      // 二级画布工具栏
      h('div', { className: 'sw-ftpl-msub' },
        h('div', { className: 'sw-ftpl-msub-l' },
          h('div', { className: 'sw-seg', role: 'group', 'aria-label': '字段显示方式' },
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
          ),
          mode === 'edit'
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
          !isMobile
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
          mode === 'edit'
            ? h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: !canUndo,
              title: '撤销（Ctrl+Z）',
              onClick: doUndo,
            }, '撤销')
            : null,
          mode === 'edit'
            ? h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: !canRedo,
              title: '重做（Ctrl+Shift+Z / Ctrl+Y）',
              onClick: doRedo,
            }, '重做')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: checkBusy,
            title: '调用服务端接口核验变量与模板语法',
            onClick: () => { void runServerValidate() },
          }, checkBusy ? '校验中…' : '校验变量'),
        ),
      ),

      // 服务端变量校验结果状态条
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

      // 中央灰底工作台 + 居中 A4 白纸画布（浏览 / 编辑双态）
      h('div', { ref: stageRef, className: 'sw-ftpl-stage' },
        h('div', {
          className: 'sw-ftpl-paper-zoom',
          style: !isMobile && paperScale !== 1
            ? {
                width: String(Math.round(A4_PAPER_WIDTH_PX * paperScale)) + 'px',
                minHeight: String(Math.round(A4_PAPER_HEIGHT_PX * paperScale)) + 'px',
              }
            : undefined,
        },
          h('div', {
            className: 'sw-ftpl-paper' + (mode === 'view' ? ' is-preview' : ''),
            style: {
              ...paperFormatStyle,
              ...(!isMobile && paperScale !== 1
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
    confirmCloseOpen
      ? h(ConfirmDialog, {
        title: '有未应用的模板改动',
        sub: '关闭前是否将当前编辑应用到固定模板？',
        cancelLabel: '继续编辑',
        discardLabel: '放弃改动',
        discardDanger: true,
        confirmLabel: '应用并关闭',
        onCancel: () => setConfirmCloseOpen(false),
        onDiscard: () => props.onClose(),
        onConfirm: () => props.onApply(draft),
      })
      : null,
    insertPopPortal,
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
              + (usage.aiSlotCount > 0 ? ` · AI 槽位 ${String(usage.aiSlotCount)}` : ''),
          ),
          usage.missingVars.length > 0
            ? h('span', {
              className: 'sw-ftpl-missbadge',
              title: '以下引用变量未填且无兜底值：' + usage.missingVars.join('、'),
            }, '缺值：' + usage.missingVars.slice(0, 3).join('、') + (usage.missingVars.length > 3 ? '…' : ''))
            : null,
        ),
        h('div', { className: 'sw-ftpl-card-hr' },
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
