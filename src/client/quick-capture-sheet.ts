/**
 * 贴键盘极速速记条（系统输入法语音 · 0 费用模式）：
 *  - 监听 window.visualViewport 动态计算软键盘占高，面板紧贴软键盘正上方（桌面端回落居中靠下悬浮卡片）；
 *  - 挂载后立即在 useLayoutEffect 与 requestAnimationFrame 内自动聚焦输入框，尽量一键唤起手机输入法；
 *  - 用户点键盘麦克风实时流式上屏、顺手改错，一键「贴便签」「记待办」或「发给助手」，全程 0 Token、0 接口费；
 *  - 支持临时切至「录音留原声」或打开语音与速记设置。
 */
import {
  createElement as h,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { MemoColor } from '../api.js'
import {
  MEMO_COLOR_OPTIONS,
  notifyMemoMutated,
  notifyTodoMutated,
} from './home-memo-logic.js'
import { API, apiPost } from './http.js'
import { getMobileKeyboardSnapshot, nudgeMobileKeyboardAlignment, subscribeMobileKeyboard } from './mobile-keyboard-guard.js'

export interface QuickCaptureSheetProps {
  open: boolean
  projectDir?: string
  projectName?: string
  toast: (s: string) => void
  onClose: () => void
  onSwitchToVoiceRecord: () => void
  onOpenSettings?: () => void
  onSendToAssistant?: (text: string) => void
}

export function QuickCaptureSheet(props: QuickCaptureSheetProps): unknown {
  const [text, setText] = useState('')
  const [color, setColor] = useState<MemoColor>('paper')
  const [attachProj, setAttachProj] = useState(true)
  const [busy, setBusy] = useState<'memo' | 'todo' | ''>('')
  const [vvMetrics, setVvMetrics] = useState<{ kbBottom: number; vvTop: number; vvHeight: number; kbOpen: boolean }>({
    kbBottom: 0,
    vvTop: 0,
    vvHeight: 0,
    kbOpen: false,
  })
  const taRef = useRef<HTMLTextAreaElement | null>(null)
  const prevOpenRef = useRef(false)

  const rawProjDir = (props.projectDir ?? '').trim()
  const rawProjName = (props.projectName ?? '').trim()
  const hasProject = rawProjDir !== ''

  // 每次打开时同步默认项目关联状态
  useEffect(() => {
    if (props.open && !prevOpenRef.current) {
      setAttachProj(hasProject)
    }
    prevOpenRef.current = props.open
  }, [props.open, hasProject])

  // 打开后立即尝试自动聚焦输入区以唤起系统输入法（同步 + 短 rAF 双保险）
  useLayoutEffect(() => {
    if (!props.open) return
    const focusInput = (): void => {
      const el = taRef.current
      if (el == null) return
      try {
        el.focus({ preventScroll: true })
        const len = el.value.length
        el.setSelectionRange(len, len)
      } catch {
        try { el.focus() } catch { /* ignore */ }
      }
      nudgeMobileKeyboardAlignment(el)
    }
    focusInput()
    if (typeof requestAnimationFrame !== 'function') return
    const rafId = requestAnimationFrame(() => focusInput())
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    }
  }, [props.open])

  // 对接全局软键盘守卫快照（同源 visualViewport 口径，含 offsetTop > 0 与高度夹紧）
  useEffect(() => {
    if (!props.open || typeof window === 'undefined') {
      setVvMetrics({ kbBottom: 0, vvTop: 0, vvHeight: 0, kbOpen: false })
      return
    }
    const applySnap = (snap: { open: boolean; kbBottom: number; vvTop: number; vvHeight: number }): void => {
      const vv = window.visualViewport
      const vvTop = snap.open ? snap.vvTop : Math.max(0, Math.round(vv?.offsetTop ?? 0))
      const vvHeight = snap.vvHeight > 0 ? snap.vvHeight : Math.max(0, Math.round(vv?.height ?? window.innerHeight))
      const kbBottom = snap.open
        ? snap.kbBottom
        : (vv != null ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0)
      const kbOpen = snap.open || kbBottom > 0
      setVvMetrics((prev) => (
        prev.kbBottom === kbBottom && prev.vvTop === vvTop && prev.vvHeight === vvHeight && prev.kbOpen === kbOpen
          ? prev
          : { kbBottom, vvTop, vvHeight, kbOpen }
      ))
    }
    applySnap(getMobileKeyboardSnapshot())
    return subscribeMobileKeyboard((snap) => applySnap(snap))
  }, [props.open])

  // 输入内容变化或键盘可视高度变化时自动增高/夹紧 textarea（防止 offsetTop > 0 时越界）
  useEffect(() => {
    if (!props.open) return
    const el = taRef.current
    if (el == null) return
    el.style.height = 'auto'
    const availH = vvMetrics.kbOpen && vvMetrics.vvHeight > 0 ? vvMetrics.vvHeight : 0
    const maxH = availH > 0 ? Math.min(200, Math.max(48, availH - 136)) : 200
    const minH = availH > 0 && availH < 300 ? 48 : 76
    const nextH = Math.min(maxH, Math.max(minH, el.scrollHeight))
    el.style.height = `${nextH}px`
  }, [props.open, text, vvMetrics.vvHeight, vvMetrics.kbOpen])

  // 全局 Esc 关闭快捷键
  useEffect(() => {
    if (!props.open || typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && busy === '') {
        e.preventDefault()
        props.onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [props.open, busy, props.onClose])

  if (!props.open) return null

  const trimmed = text.trim()
  const useProj = hasProject && attachProj
  const projLabel = rawProjName !== '' ? rawProjName : rawProjDir.split(/[\\/]/).filter(Boolean).pop() || '当前项目'

  const handleAddMemo = async (): Promise<void> => {
    if (trimmed === '' || busy !== '') return
    setBusy('memo')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/memos', {
        action: 'add',
        content: trimmed,
        color,
        ...(useProj ? { projectDir: rawProjDir, projectName: projLabel } : {}),
      })
      if (j.ok !== true) {
        props.toast(String(j.error ?? '贴入备忘便签失败'))
        return
      }
      notifyMemoMutated()
      setText('')
      props.onClose()
      props.toast('已贴入备忘便签')
    } catch (e) {
      props.toast('贴入备忘便签失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy('')
    }
  }

  const handleAddTodo = async (): Promise<void> => {
    if (trimmed === '' || busy !== '') return
    setBusy('todo')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/todos', {
        action: 'add',
        text: trimmed,
        ...(useProj ? { projectDir: rawProjDir, projectName: projLabel } : {}),
      })
      if (j.ok !== true) {
        props.toast(String(j.error ?? '记入待办事项失败'))
        return
      }
      notifyTodoMutated()
      setText('')
      props.onClose()
      props.toast('已记入待办事项')
    } catch (e) {
      props.toast('记入待办事项失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy('')
    }
  }

  const handleSendToAssistant = (): void => {
    if (trimmed === '' || busy !== '' || props.onSendToAssistant == null) return
    const payload = trimmed
    setText('')
    props.onClose()
    props.onSendToAssistant(payload)
  }

  const kbOffset = vvMetrics.kbBottom
  const maskStyle: Record<string, string> = {
    '--sw-qc-kb': `${kbOffset}px`,
    ...(vvMetrics.vvHeight > 0
      ? { '--sw-vv-h': `${vvMetrics.vvHeight}px`, '--sw-vv-top': `${vvMetrics.vvTop}px` }
      : {}),
  }

  return h('div', {
    className: 'sw-qc-mask' + (vvMetrics.kbOpen || kbOffset > 0 ? ' has-kb' : ''),
    style: maskStyle,
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': '极速速记（输入法语音 · 0 费用）',
    onClick: () => {
      if (busy === '') props.onClose()
    },
  },
    h('div', {
      className: `sw-qc-sheet is-color-${color}`,
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('div', { className: 'sw-qc-hd' },
        h('div', { className: 'sw-qc-title-wrap' },
          h('span', { className: 'sw-qc-title' }, '极速速记（输入法语音 · 0 费用）'),
        ),
        h('div', { className: 'sw-qc-hacts' },
          h('button', {
            type: 'button',
            className: 'sw-qc-rec-btn',
            disabled: busy !== '',
            title: '临时切至录音留原声（不更改默认速记模式）',
            onClick: () => {
              props.onClose()
              props.onSwitchToVoiceRecord()
            },
          }, '录音留原声'),
          props.onOpenSettings != null
            ? h('button', {
              type: 'button',
              className: 'sw-qc-cfg-btn',
              disabled: busy !== '',
              title: '语音与速记设置',
              onClick: () => props.onOpenSettings?.(),
            }, '设置')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-qc-x',
            'aria-label': '关闭极速速记',
            disabled: busy !== '',
            onClick: props.onClose,
          }, '×'),
        ),
      ),
      h('div', { className: 'sw-qc-body' },
        h('textarea', {
          ref: taRef,
          className: 'sw-qc-ta',
          rows: 3,
          value: text,
          disabled: busy !== '',
          placeholder: '点键盘麦克风说话，实时上屏…（Ctrl/Cmd+Enter 贴便签）',
          onInput: (e: { target: { value: string } }) => setText(e.target.value),
          onKeyDown: (e: {
            key: string
            ctrlKey: boolean
            metaKey: boolean
            nativeEvent?: { isComposing?: boolean }
            preventDefault(): void
          }) => {
            if (e.nativeEvent?.isComposing) return
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault()
              void handleAddMemo()
            } else if (e.key === 'Escape' && busy === '') {
              e.preventDefault()
              props.onClose()
            }
          },
        }),
      ),
      h('div', { className: 'sw-qc-ft' },
        h('div', { className: 'sw-qc-ftl' },
          h('div', { className: 'sw-memo-dot-row', role: 'radiogroup', 'aria-label': '便签颜色' },
            ...MEMO_COLOR_OPTIONS.map((c) => h('button', {
              key: c.id,
              type: 'button',
              className: `sw-memo-dot is-color-${c.id}` + (color === c.id ? ' on' : ''),
              title: c.name,
              'aria-label': c.name,
              'aria-checked': color === c.id,
              role: 'radio',
              disabled: busy !== '',
              onClick: () => setColor(c.id),
            })),
          ),
          useProj
            ? h('span', { className: 'sw-qc-proj', title: `关联当前项目：${projLabel}` },
              h('span', { className: 'sw-qc-proj-txt' }, `@${projLabel}`),
              h('button', {
                type: 'button',
                className: 'sw-qc-proj-x',
                'aria-label': '取消关联当前项目，改为全局记录',
                title: '取消关联项目（存为全局）',
                disabled: busy !== '',
                onClick: () => setAttachProj(false),
              }, '×'),
            )
            : null,
        ),
        h('div', { className: 'sw-qc-ftr' },
          props.onSendToAssistant != null
            ? h('button', {
              type: 'button',
              className: 'sw-qc-btn',
              disabled: trimmed === '' || busy !== '',
              onClick: handleSendToAssistant,
            }, '发给助手')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-qc-btn',
            disabled: trimmed === '' || busy !== '',
            onClick: () => { void handleAddTodo() },
          }, busy === 'todo' ? '保存中…' : '记待办'),
          h('button', {
            type: 'button',
            className: 'sw-qc-btn is-pri',
            disabled: trimmed === '' || busy !== '',
            onClick: () => { void handleAddMemo() },
          }, busy === 'memo' ? '保存中…' : '贴便签'),
        ),
      ),
    ),
  )
}
