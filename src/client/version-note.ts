/**
 * 全局轻量「版本修改备注」弹窗（纯 React，零外部依赖）。
 *
 * 用于手动编辑、块级就地编辑、全项目替换等生成新版本的保存入口：
 *  - 自动聚焦输入框（Enter / Ctrl+Enter 直接确认保存，Esc 取消）；
 *  - 快捷标签胶囊一键填入/追加常见修改原因；
 *  - 最近 5 条非空备注持久化在 localStorage，点击即复用；
 *  - 底部「取消」「确认保存」两按钮，备注为空也可直接确认保存。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'

export const VERSION_NOTE_TAGS = [
  '业主评审意见',
  '数据口径统一',
  '文字润色纠错',
  '表格/图表调整',
  '领导审阅修改',
] as const

const RECENT_NOTES_KEY = 'sw-version-recent-notes-v1'
const RECENT_NOTES_LIMIT = 5
const NOTE_MAX_LEN = 500

export function readRecentVersionNotes(): string[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(RECENT_NOTES_KEY)
    if (raw == null || raw === '') return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: string[] = []
    for (const item of parsed) {
      if (typeof item !== 'string') continue
      const t = item.trim()
      if (t !== '' && !out.includes(t)) out.push(t.slice(0, NOTE_MAX_LEN))
      if (out.length >= RECENT_NOTES_LIMIT) break
    }
    return out
  } catch {
    return []
  }
}

export function pushRecentVersionNote(note: string): string[] {
  const clean = note.trim().slice(0, NOTE_MAX_LEN)
  const prev = readRecentVersionNotes()
  if (clean === '') return prev
  const next = [clean, ...prev.filter((x) => x !== clean)].slice(0, RECENT_NOTES_LIMIT)
  if (typeof localStorage !== 'undefined') {
    try { localStorage.setItem(RECENT_NOTES_KEY, JSON.stringify(next)) } catch { /* 忽略配额错误 */ }
  }
  return next
}

export interface VersionNoteModalProps {
  title: string
  sub?: string
  defaultNote?: string
  busy?: boolean
  onConfirm: (note: string) => void
  onCancel: () => void
}

export function VersionNoteModal(props: VersionNoteModalProps): unknown {
  const busy = props.busy === true
  const [note, setNote] = useState(() => (props.defaultNote ?? '').slice(0, NOTE_MAX_LEN))
  const [recent] = useState<string[]>(() => readRecentVersionNotes())
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const maskDown = useRef(false)

  // 自动聚焦并选中预填内容（方便用户直接回车采纳或直接覆盖输入）
  useEffect(() => {
    const focus = (): void => {
      const el = inputRef.current
      if (el == null) return
      el.focus()
      if (el.value !== '') el.select()
    }
    focus()
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(focus) : 0
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
    }
  }, [])

  // Esc 取消（捕获阶段拦截，避免误关下层编辑器弹窗）
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      if (!busy) props.onCancel()
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [busy, props.onCancel])

  const submit = (val: string): void => {
    if (busy) return
    const clean = val.trim().slice(0, NOTE_MAX_LEN)
    if (clean !== '') pushRecentVersionNote(clean)
    props.onConfirm(clean)
  }

  const applyTag = (tag: string): void => {
    if (busy) return
    setNote((cur) => {
      const t = cur.trim()
      if (t === '') return tag
      if (t.includes(tag)) return cur
      return (t + '；' + tag).slice(0, NOTE_MAX_LEN)
    })
    inputRef.current?.focus()
  }

  const pickRecent = (item: string): void => {
    if (busy) return
    setNote(item.slice(0, NOTE_MAX_LEN))
    inputRef.current?.focus()
  }

  return h('div', {
    className: 'sw-vnote-mask',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDown.current = e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown; stopPropagation?: () => void }) => {
      e.stopPropagation?.()
      const hit = maskDown.current && e.target === e.currentTarget
      maskDown.current = false
      if (hit && !busy) props.onCancel()
    },
  },
    h('div', {
      className: 'sw-vnote-box',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': props.title,
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('div', { className: 'sw-vnote-hd' },
        h('div', { className: 'sw-vnote-hd-main' },
          h('div', { className: 'sw-vnote-title' }, props.title),
          props.sub != null && props.sub !== ''
            ? h('div', { className: 'sw-vnote-sub' }, props.sub)
            : null,
        ),
        h('button', {
          type: 'button',
          className: 'sw-x',
          disabled: busy,
          title: '取消（Esc）',
          'aria-label': '取消',
          onClick: props.onCancel,
        }, '×'),
      ),
      h('div', { className: 'sw-vnote-bd' },
        h('textarea', {
          ref: inputRef,
          className: 'sw-vnote-in',
          rows: 2,
          maxLength: NOTE_MAX_LEN,
          disabled: busy,
          value: note,
          placeholder: '输入本次修改原因（选填，回车直接保存）…',
          'aria-label': '版本修改备注',
          onChange: (e: { target: { value: string } }) => setNote(e.target.value),
          onKeyDown: (e: {
            key: string
            shiftKey: boolean
            ctrlKey: boolean
            metaKey: boolean
            isComposing?: boolean
            preventDefault(): void
            stopPropagation(): void
          }) => {
            if (e.isComposing) return
            if (e.key === 'Enter' && (!e.shiftKey || e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              e.stopPropagation()
              submit(note)
            }
          },
        }),
        h('div', { className: 'sw-vnote-sec' },
          h('span', { className: 'sw-vnote-lbl' }, '快捷标签'),
          h('div', { className: 'sw-vnote-tags' },
            VERSION_NOTE_TAGS.map((tag) => h('button', {
              key: tag,
              type: 'button',
              className: 'sw-vnote-tag' + (note.includes(tag) ? ' on' : ''),
              disabled: busy,
              onClick: () => applyTag(tag),
            }, tag)),
          ),
        ),
        recent.length > 0
          ? h('div', { className: 'sw-vnote-sec' },
            h('span', { className: 'sw-vnote-lbl' }, '最近备注'),
            h('div', { className: 'sw-vnote-recents' },
              recent.map((item, i) => h('button', {
                key: 'rn-' + String(i),
                type: 'button',
                className: 'sw-vnote-recent',
                disabled: busy,
                title: '点击填入：' + item,
                onClick: () => pickRecent(item),
              }, item)),
            ),
          )
          : null,
      ),
      h('div', { className: 'sw-vnote-ft' },
        h('span', { className: 'sw-hint' }, String(note.trim().length) + '/' + String(NOTE_MAX_LEN)),
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: busy,
          onClick: props.onCancel,
        }, '取消'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: busy,
          onClick: () => submit(note),
        }, busy ? '保存中…' : '确认保存'),
      ),
    ),
  )
}
