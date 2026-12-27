/**
 * 全局统一 AI 润色浮窗（唯一真源）：
 *  - 合稿全文预览（`assemblepreview.ts`）与正文块级直编（`blockeditor.ts`，覆盖节点详情与版本对比）共用；
 *  - 上方为可自由编辑的提示词输入框（回车直交 `POST /polish`），下方展示 `GET /polish/presets` 读取的快捷预设标签
 *    ——点击预设将提示词填入输入框（可继续修改后再点「开始润色」），支持「管理预设」增删改存回 `POST /polish/presets`；
 *  - 润色进行中显示带 CSS `@keyframes sw-spin` 旋转动画的「AI 润色中…」，并通知调用方冻结当前选区/编辑块；
 *  - 润色完成后展示红字对比结果，支持「采纳替换 / 重新生成 / 取消」。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { diffSegments } from './redline.js'
import { isImeComposing, isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { getWorkspaceAvailWidth } from './im-dock-state.js'
import { getMobileKeyboardSnapshot, subscribeMobileKeyboard } from './mobile-keyboard-guard.js'

export interface PolishPresetItem {
  id: string
  label: string
  instruction: string
}

export interface PolishPopoverProps {
  x: number
  y: number
  selectedText: string
  scopeLabel?: string
  dialog?: string
  onApply: (polishedText: string) => void | Promise<void>
  onClose: () => void
  onBusyChange?: (busy: boolean) => void
  toast?: (msg: string) => void
}

function useVisualViewportMetrics(): { kbBottom: number; vvTop: number; vvHeight: number | null } {
  const [metrics, setMetrics] = useState<{ kbBottom: number; vvTop: number; vvHeight: number | null }>({
    kbBottom: 0,
    vvTop: 0,
    vvHeight: null,
  })
  useEffect(() => {
    if (typeof window === 'undefined') return
    const applySnap = (snap: { open: boolean; kbBottom: number; vvTop: number; vvHeight: number }): void => {
      const vv = window.visualViewport
      const vvTop = snap.open ? snap.vvTop : Math.max(0, Math.round(vv?.offsetTop ?? 0))
      const rawH = snap.vvHeight > 0 ? snap.vvHeight : (vv?.height ?? 0)
      const vvHeight = rawH > 0 ? Math.round(rawH) : null
      const kbBottom = snap.open
        ? snap.kbBottom
        : (vv != null ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0)
      setMetrics((prev) => (
        prev.kbBottom === kbBottom && prev.vvTop === vvTop && prev.vvHeight === vvHeight
          ? prev
          : { kbBottom, vvTop, vvHeight }
      ))
    }
    applySnap(getMobileKeyboardSnapshot())
    return subscribeMobileKeyboard((snap) => applySnap(snap))
  }, [])
  return metrics
}

function usePopoverDrag(popRef: { current: HTMLDivElement | null }): {
  dragPos: { left: number; top: number } | null
  dragging: boolean
  headerDragProps: {
    title: string
    onPointerDown: (e: {
      pointerId: number
      pointerType?: string
      button?: number
      clientX: number
      clientY: number
      target: EventTarget | null
      currentTarget: EventTarget | null
      preventDefault(): void
      stopPropagation(): void
    }) => void
    onPointerMove: (e: { pointerId: number; clientX: number; clientY: number }) => void
    onPointerUp: (e: { pointerId: number; currentTarget: EventTarget | null }) => void
    onPointerCancel: (e: { pointerId: number; currentTarget: EventTarget | null }) => void
  }
} {
  const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    origLeft: number
    origTop: number
  } | null>(null)

  const clampPos = (rawLeft: number, rawTop: number): { left: number; top: number } => {
    const vw = getWorkspaceAvailWidth()
    const snap = getMobileKeyboardSnapshot()
    const vvTop = snap.open ? snap.vvTop : (typeof window !== 'undefined' ? Math.max(0, Math.round(window.visualViewport?.offsetTop ?? 0)) : 0)
    const vh = snap.vvHeight > 0
      ? snap.vvHeight
      : (typeof window !== 'undefined' ? (window.visualViewport?.height ?? window.innerHeight) : 800)
    const rect = popRef.current?.getBoundingClientRect()
    const pw = rect != null && rect.width > 0 ? rect.width : Math.min(460, vw - 16)
    const ph = rect != null && rect.height > 0 ? rect.height : 240
    const minL = 8
    const maxL = Math.max(8, vw - Math.min(pw, vw - 16) - 8)
    const minT = vvTop + 8
    const maxT = Math.max(minT, vvTop + vh - Math.min(ph, vh - 16) - 8)
    return {
      left: Math.round(Math.max(minL, Math.min(rawLeft, maxL))),
      top: Math.round(Math.max(minT, Math.min(rawTop, maxT))),
    }
  }

  useEffect(() => {
    if (dragPos == null || typeof window === 'undefined') return
    const onResize = (): void => {
      setDragPos((cur) => (cur == null ? null : clampPos(cur.left, cur.top)))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [dragPos != null])

  return {
    dragPos,
    dragging,
    headerDragProps: {
      title: '按住拖动浮窗位置',
      onPointerDown: (e) => {
        const target = e.target as HTMLElement | null
        if (target?.closest('button, input, textarea, select, a') != null) return
        if (e.pointerType === 'mouse' && e.button !== 0) return
        const box = popRef.current
        const rect = box?.getBoundingClientRect()
        if (rect == null) return
        e.preventDefault()
        e.stopPropagation()
        const curEl = e.currentTarget as HTMLElement | null
        try { curEl?.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
        dragRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          origLeft: rect.left,
          origTop: rect.top,
        }
        setDragPos(clampPos(rect.left, rect.top))
        setDragging(true)
      },
      onPointerMove: (e) => {
        const st = dragRef.current
        if (st == null || st.pointerId !== e.pointerId) return
        setDragPos(clampPos(st.origLeft + (e.clientX - st.startX), st.origTop + (e.clientY - st.startY)))
      },
      onPointerUp: (e) => {
        const st = dragRef.current
        if (st == null || st.pointerId !== e.pointerId) return
        const curEl = e.currentTarget as HTMLElement | null
        try { curEl?.releasePointerCapture?.(e.pointerId) } catch { /* ignore */ }
        dragRef.current = null
        setDragging(false)
      },
      onPointerCancel: (e) => {
        const st = dragRef.current
        if (st == null || st.pointerId !== e.pointerId) return
        const curEl = e.currentTarget as HTMLElement | null
        try { curEl?.releasePointerCapture?.(e.pointerId) } catch { /* ignore */ }
        dragRef.current = null
        setDragging(false)
      },
    },
  }
}

let cachedPresets: PolishPresetItem[] = []

export function PolishPopover(props: PolishPopoverProps): unknown {
  const [presets, setPresets] = useState<PolishPresetItem[]>(cachedPresets)
  const [instruction, setInstruction] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [resultText, setResultText] = useState<string | null>(null)
  const [managingPresets, setManagingPresets] = useState(false)
  const [presetDrafts, setPresetDrafts] = useState<PolishPresetItem[]>(() => cachedPresets.map((p) => ({ ...p })))
  const [savingPresets, setSavingPresets] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const vvMetrics = useVisualViewportMetrics()
  const { dragPos, dragging, headerDragProps } = usePopoverDrag(popRef)

  const syncTaHeight = (el: HTMLTextAreaElement | null): void => {
    if (el == null) return
    el.style.height = 'auto'
    el.style.height = String(Math.min(200, Math.max(66, el.scrollHeight))) + 'px'
  }

  useEffect(() => {
    syncTaHeight(inputRef.current)
  }, [instruction, managingPresets])

  const vw = getWorkspaceAvailWidth()
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const left = Math.max(12, Math.min(props.x, vw - 476))
  const top = Math.max(48, Math.min(props.y, vh - 380))

  useEffect(() => {
    let alive = true
    void apiGet<{ ok?: boolean; presets?: PolishPresetItem[] }>(API + '/polish/presets')
      .then((j) => {
        if (!alive) return
        if (j.ok === true && Array.isArray(j.presets)) {
          cachedPresets = j.presets
          setPresets(j.presets)
          setPresetDrafts((cur) => (cur.length === 0 ? j.presets!.map((p) => ({ ...p })) : cur))
        }
      })
      .catch(() => { /* ignore */ })
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
    }
    return () => { alive = false }
  }, [])

  useEffect(() => {
    props.onBusyChange?.(busy)
  }, [busy])

  useEffect(() => () => {
    props.onBusyChange?.(false)
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        props.onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [props.onClose])

  const runPolish = async (overrideInstruction?: string): Promise<void> => {
    if (busy) return
    const inst = (overrideInstruction ?? instruction).trim()
    if (inst === '') {
      setErr('请输入润色要求或点选下方快捷预设')
      inputRef.current?.focus({ preventScroll: true })
      return
    }
    setInstruction(inst)
    setBusy(true)
    setErr('')
    setResultText(null)
    try {
      const j = await apiPost<{ ok?: boolean; text?: string; error?: string }>(API + '/polish', {
        ...(props.dialog ? { dialog: props.dialog } : {}),
        selectedText: props.selectedText,
        instruction: inst,
      })
      if (j.ok !== true || typeof j.text !== 'string' || j.text.trim() === '') {
        setErr(String(j.error ?? 'AI 润色未返回有效内容'))
        return
      }
      setResultText(j.text.trim())
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const savePresets = async (): Promise<void> => {
    if (savingPresets) return
    setSavingPresets(true)
    setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; presets?: PolishPresetItem[]; error?: string }>(API + '/polish/presets', {
        presets: presetDrafts,
      })
      if (j.ok !== true || !Array.isArray(j.presets)) {
        setErr(String(j.error ?? '保存预设失败'))
        return
      }
      cachedPresets = j.presets
      setPresets(j.presets)
      setPresetDrafts(j.presets.map((p) => ({ ...p })))
      setManagingPresets(false)
      props.toast?.('已保存润色快捷预设')
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingPresets(false)
    }
  }

  const handleApply = async (): Promise<void> => {
    if (resultText == null) return
    try {
      await props.onApply(resultText)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }

  const effLeft = dragPos != null ? dragPos.left : left
  const effTop = dragPos != null ? dragPos.top : top
  const popStyle: Record<string, string> = {
    left: String(effLeft) + 'px',
    top: String(effTop) + 'px',
    ...(vvMetrics.kbBottom > 0 ? { '--sw-kb-bottom': String(vvMetrics.kbBottom) + 'px' } : {}),
    ...(vvMetrics.vvTop > 0 ? { '--sw-vv-top': String(vvMetrics.vvTop) + 'px' } : {}),
    ...(vvMetrics.vvHeight != null && vvMetrics.vvHeight > 0 ? { '--sw-vv-h': String(vvMetrics.vvHeight) + 'px' } : {}),
  }

  return h('div', {
    ref: popRef,
    className: 'sw-ap-polish' + (dragPos != null ? ' is-dragged' : '') + (dragging ? ' is-dragging' : ''),
    style: popStyle,
    onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
    onTouchStart: (e: { stopPropagation(): void }) => e.stopPropagation(),
  },
    h('div', {
      className: 'sw-ap-polish-hd',
      ...headerDragProps,
    },
      h('span', { className: 'sw-ap-polish-grip', 'aria-hidden': 'true' }, '⋮⋮'),
      h('span', null, '✨ AI 润色'),
      h('span', { className: 'sw-grow' }),
      h('button', {
        type: 'button',
        className: 'sw-mini' + (managingPresets ? ' on' : ''),
        disabled: busy,
        onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
        onClick: () => {
          setManagingPresets((v) => !v)
          setPresetDrafts(presets.map((p) => ({ ...p })))
          setErr('')
        },
      }, managingPresets ? '返回润色' : '管理预设'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        title: '关闭（Esc）',
        onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
        onClick: () => props.onClose(),
      }, '×'),
    ),
    managingPresets
      ? h('div', { className: 'sw-ap-polish-pm' },
        presetDrafts.map((p, idx) => h('div', { key: p.id + '-' + String(idx), className: 'sw-ap-polish-pmrow' },
          h('input', {
            type: 'text',
            className: 'sw-ap-polish-in',
            style: { flex: '0 0 88px' },
            placeholder: '名称',
            value: p.label,
            onInput: (e: { target: { value: string } }) => {
              const v = e.target.value
              setPresetDrafts((cur) => cur.map((it, i) => (i === idx ? { ...it, label: v } : it)))
            },
          }),
          h('textarea', {
            rows: 2,
            className: 'sw-ap-polish-ta',
            style: { minHeight: '48px' },
            placeholder: '润色提示词',
            value: p.instruction,
            onInput: (e: { target: { value: string } }) => {
              const v = e.target.value
              setPresetDrafts((cur) => cur.map((it, i) => (i === idx ? { ...it, instruction: v } : it)))
            },
          }),
          h('button', {
            type: 'button',
            className: 'sw-mini danger',
            onClick: () => setPresetDrafts((cur) => cur.filter((_, i) => i !== idx)),
          }, '删'),
        )),
        h('div', { className: 'sw-ap-polish-ft', style: { justifyContent: 'space-between', marginTop: '4px' } },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => setPresetDrafts((cur) => [...cur, { id: 'p_' + String(Date.now()), label: '', instruction: '' }]),
          }, '+ 新增预设'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: savingPresets,
            onClick: () => { void savePresets() },
          }, savingPresets ? '保存中…' : '保存预设'),
        ),
      )
      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
        // 1. 上方：多行可自由编辑的提示词输入框（回车直交，Shift+Enter 换行，自动增高）
        h('div', { className: 'sw-ap-polish-row' },
          h('textarea', {
            ref: inputRef,
            rows: 3,
            className: 'sw-ap-polish-ta',
            placeholder: '输入润色要求（或点选下方预设填入后修改），回车提交，Shift+Enter 换行…',
            value: instruction,
            disabled: busy,
            onInput: (e: { target: HTMLTextAreaElement }) => {
              setInstruction(e.target.value)
              syncTaHeight(e.target)
            },
            onKeyDown: (e: { key: string; code?: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean; keyCode?: number; preventDefault(): void }) => {
              if (shortcutKeyOf(e) === 'enter' && !e.shiftKey && !isImeComposing(e)) {
                e.preventDefault()
                void runPolish()
              }
            },
          }),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            style: { alignSelf: 'flex-start' },
            disabled: busy,
            onClick: () => { void runPolish() },
          }, busy
            ? h('span', { className: 'sw-ap-polish-btnin' }, h('span', { className: 'sw-spin' }), '润色中…')
            : '开始润色'),
        ),
        // 2. 输入框下方：快捷预设标签（点击填入输入框，供继续修改或直接提交）
        presets.length > 0
          ? h('div', { className: 'sw-ap-polish-chips' },
            presets.map((p) => h('button', {
              key: p.id,
              type: 'button',
              className: 'sw-ap-polish-chip' + (instruction.trim() === p.instruction.trim() ? ' on' : ''),
              disabled: busy,
              title: '点击填入提示词：' + p.instruction,
              onClick: () => {
                setInstruction(p.instruction)
                setErr('')
                inputRef.current?.focus({ preventScroll: true })
              },
            }, p.label)),
          )
          : null,
        // 3. 润色中转圈动画提示
        busy
          ? h('div', { className: 'sw-ap-polish-loading' },
            h('span', { className: 'sw-spin' }),
            h('span', null, 'AI 润色中…（已锁定当前片段，请稍候）'),
          )
          : null,
        err !== '' ? h('div', { className: 'sw-ap-inline-bar-err', style: { maxWidth: '100%' } }, err) : null,
        // 4. 结果红字对比与采纳
        resultText != null
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('div', { className: 'sw-ap-polish-diff', 'aria-label': '原文与润色稿红字对比' },
              diffSegments(props.selectedText, resultText).map((seg, si) => (
                seg.kind === 'del'
                  ? h('del', { key: 'd-' + String(si), className: 'sw-ap-pol-del' }, seg.text)
                  : seg.kind === 'ins'
                    ? h('ins', { key: 'i-' + String(si), className: 'sw-ap-pol-ins' }, seg.text)
                    : h('span', { key: 's-' + String(si) }, seg.text)
              )),
            ),
            h('div', { className: 'sw-ap-polish-ft' },
              h('button', {
                type: 'button',
                className: 'sw-btn',
                disabled: busy,
                onClick: () => { void runPolish() },
              }, '重新生成'),
              h('button', {
                type: 'button',
                className: 'sw-btn',
                onClick: () => props.onClose(),
              }, '取消'),
              h('button', {
                type: 'button',
                className: 'sw-btn pri',
                onClick: () => { void handleApply() },
              }, '采纳替换'),
            ),
          )
          : null,
      ),
  )
}

export interface CommentPopoverProps {
  x: number
  y: number
  dialog: string
  selectedText: string
  nodeId?: string
  sectionTitle?: string
  onAdded?: () => void
  onClose: () => void
  toast?: (msg: string) => void
}

/** 轻量批注浮窗：自动带出所选摘录与所在节，提交后写入意见修订中心（POST /revision/item/add） */
export function CommentPopover(props: CommentPopoverProps): unknown {
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const taRef = useRef<HTMLTextAreaElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const vvMetrics = useVisualViewportMetrics()
  const { dragPos, dragging, headerDragProps } = usePopoverDrag(popRef)

  const vw = getWorkspaceAvailWidth()
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const left = Math.max(12, Math.min(props.x, vw - 476))
  const top = Math.max(48, Math.min(props.y, vh - 320))

  useEffect(() => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => taRef.current?.focus({ preventScroll: true }))
    }
    if (typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        props.onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [props.onClose])

  const submit = async (): Promise<void> => {
    if (busy) return
    const txt = comment.trim()
    if (txt === '') {
      setErr('请输入批注内容')
      taRef.current?.focus({ preventScroll: true })
      return
    }
    setBusy(true)
    setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/revision/item/add', {
        dialog: props.dialog,
        quote: props.selectedText,
        comment: txt,
        ...(props.nodeId ? { nodeId: props.nodeId } : {}),
        ...(props.sectionTitle ? { sectionTitle: props.sectionTitle } : {}),
      })
      if (j.ok !== true) {
        setErr(String(j.error ?? '保存批注失败'))
        return
      }
      props.toast?.('💬 已添加批注到意见修订中心（可在「意见修订中心 → 在线批注」查看闭环）')
      props.onAdded?.()
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const effLeft = dragPos != null ? dragPos.left : left
  const effTop = dragPos != null ? dragPos.top : top
  const cmtPopStyle: Record<string, string> = {
    left: String(effLeft) + 'px',
    top: String(effTop) + 'px',
    ...(vvMetrics.kbBottom > 0 ? { '--sw-kb-bottom': String(vvMetrics.kbBottom) + 'px' } : {}),
    ...(vvMetrics.vvTop > 0 ? { '--sw-vv-top': String(vvMetrics.vvTop) + 'px' } : {}),
    ...(vvMetrics.vvHeight != null && vvMetrics.vvHeight > 0 ? { '--sw-vv-h': String(vvMetrics.vvHeight) + 'px' } : {}),
  }

  return h('div', {
    ref: popRef,
    className: 'sw-ap-polish' + (dragPos != null ? ' is-dragged' : '') + (dragging ? ' is-dragging' : ''),
    style: cmtPopStyle,
    onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
    onTouchStart: (e: { stopPropagation(): void }) => e.stopPropagation(),
  },
    h('div', { className: 'sw-ap-polish-hd', ...headerDragProps },
      h('span', { className: 'sw-ap-polish-grip', 'aria-hidden': 'true' }, '⋮⋮'),
      h('span', null, '💬 添加批注'),
      props.sectionTitle != null && props.sectionTitle !== ''
        ? h('span', { className: 'sw-dim', style: { fontSize: '11.5px', fontWeight: 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '240px' } }, '· ' + props.sectionTitle)
        : null,
      h('span', { className: 'sw-grow' }),
      h('button', { type: 'button', className: 'sw-mini', title: '关闭（Esc）', onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(), onClick: () => props.onClose() }, '×'),
    ),
    props.selectedText.trim() !== ''
      ? h('div', { className: 'sw-ap-cmt-quote', title: '引用摘录' }, '「' + props.selectedText.trim().slice(0, 180) + (props.selectedText.trim().length > 180 ? '…' : '') + '」')
      : null,
    h('textarea', {
      ref: taRef,
      rows: 3,
      className: 'sw-ap-polish-ta',
      placeholder: '输入修订意见或批注内容（Ctrl+Enter 提交，Esc 取消）…',
      value: comment,
      disabled: busy,
      onInput: (e: { target: { value: string } }) => setComment(e.target.value),
      onKeyDown: (e: { key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; preventDefault(): void }) => {
        if (shortcutKeyOf(e) === 'enter' && isModKey(e)) {
          e.preventDefault()
          void submit()
        }
      },
    }),
    err !== '' ? h('div', { className: 'sw-ap-inline-bar-err', style: { maxWidth: '100%' } }, err) : null,
    h('div', { className: 'sw-ap-polish-ft' },
      h('button', { type: 'button', className: 'sw-btn', disabled: busy, onClick: () => props.onClose() }, '取消'),
      h('button', { type: 'button', className: 'sw-btn pri', disabled: busy, onClick: () => { void submit() } }, busy ? '提交中…' : '提交批注'),
    ),
  )
}
