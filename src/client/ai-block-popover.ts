/**
 * 全局唯一 AI 生成块配置浮窗（`AiBlockConfigPopover`）与通用单块生成调用器：
 *  - 由封面/配套材料编辑器（`coverblock-page.ts`）与正文/知识库块编辑器（`blockeditor-render.ts`）共同复用；
 *  - 经 `document.body` Portal 挂载，视口底部空间不足时自动向上翻转（`placement: 'top'`）并限制 `maxHeight` 内部滚动；
 *  - 传入 `chapters` 时展示分组多选参考素材与搜索过滤；无项目上下文（如全局知识库/全局封面库）时自动隐藏参考素材区。
 */
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiPost } from './http.js'
import { getWorkspaceAvailWidth } from './im-dock-state.js'

export interface AiBlockChapterOption {
  id: string
  title: string
  headingNum?: string
  parentTitle?: string
  groupTitle?: string
  hasContent?: boolean
}

export interface AiBlockConfigPopoverProps {
  open: boolean
  anchorRef: { current: HTMLElement | null }
  blockName: string
  prompt: string
  deps: string[]
  /** 可选参考素材（项目内章节/表单列表）；不传或空数组时自动隐藏参考素材多选区 */
  chapters?: AiBlockChapterOption[]
  /** 是否处于生成中 */
  generating?: boolean
  /** 是否已有生成正文（用于切换主按钮文案「立即生成 / 重新生成」） */
  hasGeneratedText?: boolean
  /** 标题栏右侧额外按钮（如封面块上下移排序按钮） */
  headerExtra?: unknown
  /** 附加重定位触发依赖（如画布宽高/缩放变化） */
  repositionDeps?: readonly unknown[]
  onChangeBlockName: (nextName: string) => void
  onChangePrompt: (nextPrompt: string) => void
  onChangeDeps: (nextDeps: string[]) => void
  onGenerate?: () => void
  onDelete?: () => void
  onClose: () => void
}

export interface EditorAiBlockGenerateRequest {
  dialog?: string
  blockName?: string
  prompt: string
  deps?: string[]
  docContext?: string
}

export interface EditorAiBlockGenerateResponse {
  ok: boolean
  text?: string
  error?: string
}

/** 调用通用单块生成接口 `POST /editor/ai-block-generate` */
export async function requestEditorAiBlockGenerate(
  req: EditorAiBlockGenerateRequest,
): Promise<EditorAiBlockGenerateResponse> {
  try {
    const j = await apiPost<EditorAiBlockGenerateResponse>(API + '/editor/ai-block-generate', {
      ...(req.dialog != null && req.dialog.trim() !== '' ? { dialog: req.dialog.trim() } : {}),
      ...(req.blockName != null && req.blockName.trim() !== '' ? { blockName: req.blockName.trim() } : {}),
      prompt: req.prompt,
      ...(req.deps != null && req.deps.length > 0 ? { deps: req.deps } : {}),
      ...(req.docContext != null && req.docContext.trim() !== '' ? { docContext: req.docContext } : {}),
    })
    if (j.ok === true && typeof j.text === 'string' && j.text.trim() !== '') {
      return { ok: true, text: j.text }
    }
    return { ok: false, error: typeof j.error === 'string' && j.error !== '' ? j.error : 'AI 未返回有效正文' }
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export function AiBlockConfigPopover(props: AiBlockConfigPopoverProps): unknown {
  const popRef = useRef<HTMLDivElement | null>(null)
  const [depQuery, setDepQuery] = useState('')
  const [pos, setPos] = useState<{
    top: number
    left: number
    width: number
    maxHeight: number
    placement: 'bottom' | 'top'
  } | null>(null)

  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose

  useEffect(() => {
    if (!props.open) setDepQuery('')
  }, [props.open])

  const extraDeps = props.repositionDeps ?? []
  useLayoutEffect(() => {
    if (!props.open || typeof window === 'undefined') {
      setPos(null)
      return
    }
    const syncPos = (): void => {
      const anchor = props.anchorRef.current
      if (anchor == null) return
      const rect = anchor.getBoundingClientRect()
      const vw = getWorkspaceAvailWidth()
      const vh = window.innerHeight || 800
      const pad = 12
      const gap = 6
      const maxAllowH = Math.max(200, Math.min(520, vh - pad * 2))
      const popW = Math.min(520, Math.max(280, Math.min(vw - pad * 2, Math.max(rect.width, 460))))
      const left = Math.max(pad, Math.min(rect.left, vw - popW - pad))
      const measuredH = popRef.current?.offsetHeight ?? 0
      const estH = measuredH > 60 ? measuredH : Math.min(440, maxAllowH)
      const spaceBelow = vh - rect.bottom - gap - pad
      const spaceAbove = rect.top - gap - pad

      let placement: 'bottom' | 'top' = 'bottom'
      let maxHeight = maxAllowH
      let top = rect.bottom + gap

      if (spaceBelow >= estH) {
        placement = 'bottom'
        maxHeight = Math.min(maxAllowH, Math.max(220, spaceBelow))
        top = rect.bottom + gap
      } else if (spaceAbove >= estH || (spaceAbove >= 240 && spaceAbove > spaceBelow)) {
        placement = 'top'
        maxHeight = Math.min(maxAllowH, Math.max(220, spaceAbove))
        top = Math.max(pad, rect.top - Math.min(estH, maxHeight) - gap)
      } else if (spaceBelow >= 240) {
        placement = 'bottom'
        maxHeight = Math.min(maxAllowH, spaceBelow)
        top = rect.bottom + gap
      } else {
        placement = spaceAbove >= spaceBelow ? 'top' : 'bottom'
        maxHeight = maxAllowH
        const clampedH = Math.min(estH, maxHeight)
        const preferTop = placement === 'top' ? rect.top - clampedH - gap : rect.bottom + gap
        top = Math.max(pad, Math.min(preferTop, vh - clampedH - pad))
      }

      if (top < pad) top = pad
      const renderH = Math.min(estH, maxHeight)
      if (top + renderH > vh - pad) {
        top = Math.max(pad, vh - renderH - pad)
      }

      const next = {
        top: Math.round(top),
        left: Math.round(left),
        width: Math.round(popW),
        maxHeight: Math.round(maxHeight),
        placement,
      }
      setPos((prev) => (
        prev != null
        && prev.top === next.top
        && prev.left === next.left
        && prev.width === next.width
        && prev.maxHeight === next.maxHeight
        && prev.placement === next.placement
          ? prev
          : next
      ))
    }

    syncPos()
    const rafId = window.requestAnimationFrame(syncPos)
    window.addEventListener('scroll', syncPos, true)
    window.addEventListener('resize', syncPos)
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncPos)
      if (props.anchorRef.current != null) ro.observe(props.anchorRef.current)
      if (popRef.current != null) ro.observe(popRef.current)
    }
    return () => {
      window.cancelAnimationFrame(rafId)
      window.removeEventListener('scroll', syncPos, true)
      window.removeEventListener('resize', syncPos)
      ro?.disconnect()
    }
  }, [props.open, props.deps.length, depQuery, props.chapters?.length ?? 0, ...extraDeps])

  useEffect(() => {
    if (!props.open || typeof document === 'undefined') return
    const onOutsideDown = (e: MouseEvent): void => {
      const target = e.target as Node | null
      if (target == null) return
      if (popRef.current != null && popRef.current.contains(target)) return
      if (target instanceof Element && target.closest('[data-sw-ai-cfg-trigger]') != null) return
      onCloseRef.current()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onCloseRef.current()
      }
    }
    document.addEventListener('mousedown', onOutsideDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onOutsideDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [props.open])

  if (!props.open || typeof document === 'undefined' || document.body == null) return null

  const chapters = props.chapters ?? []
  const hasChapters = chapters.length > 0
  const chapterById = new Map(chapters.map((c) => [c.id, c]))
  const queryTokens = depQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const filteredChapters = queryTokens.length === 0
    ? chapters
    : chapters.filter((c) => {
      const hay = [c.headingNum ?? '', c.title, c.groupTitle ?? '', c.parentTitle ?? '', c.id].join(' ').toLowerCase()
      return queryTokens.every((t) => hay.includes(t))
    })
  const groupedChapters: Array<{ group: string; items: AiBlockChapterOption[] }> = []
  const groupIdx = new Map<string, number>()
  for (const c of filteredChapters) {
    const gName = (c.groupTitle ?? '').trim() || '其他素材'
    const idx = groupIdx.get(gName)
    if (idx == null) {
      groupIdx.set(gName, groupedChapters.length)
      groupedChapters.push({ group: gName, items: [c] })
    } else {
      groupedChapters[idx].items.push(c)
    }
  }

  const toggleDep = (depId: string): void => {
    const nextDeps = props.deps.includes(depId)
      ? props.deps.filter((x) => x !== depId)
      : [...props.deps, depId]
    props.onChangeDeps(nextDeps)
  }

  const generating = props.generating === true
  const hasGeneratedText = props.hasGeneratedText === true

  return createPortal(
    h('div', {
      ref: popRef,
      className: 'sw-cov-ai-pop' + (pos?.placement === 'top' ? ' is-top' : ''),
      role: 'dialog',
      'aria-label': 'AI段落配置',
      style: pos != null
        ? {
          top: String(pos.top) + 'px',
          left: String(pos.left) + 'px',
          width: String(pos.width) + 'px',
          maxHeight: String(pos.maxHeight) + 'px',
        }
        : { top: '-9999px', left: '-9999px', visibility: 'hidden' as const },
      onClick: (e: MouseEvent) => e.stopPropagation(),
      onMouseDown: (e: MouseEvent) => e.stopPropagation(),
    },
      h('div', { className: 'sw-cov-ai-pop-hd' },
        h('span', { className: 'sw-cov-ai-pop-title' }, '✨ AI段落配置'),
        h('div', { className: 'sw-cov-ai-pop-hacts' },
          props.headerExtra ?? null,
          h('button', {
            type: 'button',
            className: 'sw-be-btn',
            title: '收起配置浮窗',
            onClick: props.onClose,
          }, '×'),
        ),
      ),
      h('div', { className: 'sw-cov-ai-pop-bd' },
        h('div', { className: 'sw-cov-ai-pop-row' },
          h('label', { className: 'sw-cov-ai-pop-lbl is-inline' }, '段落名称'),
          h('input', {
            className: 'sw-input sw-cov-ai-pop-input',
            value: props.blockName,
            placeholder: '如：核心结论、建设背景',
            onInput: (e: { target: { value: string } }) => props.onChangeBlockName(e.target.value),
          }),
        ),
        h('div', { className: 'sw-cov-ai-pop-field' },
          h('label', { className: 'sw-cov-ai-pop-lbl' }, '写作提示词'),
          h('textarea', {
            className: 'sw-input sw-cov-ai-pop-ta',
            rows: 3,
            value: props.prompt,
            placeholder: '描述该 AI段落的写作目标、要点、口径与字数要求…',
            onInput: (e: { target: { value: string } }) => props.onChangePrompt(e.target.value),
          }),
        ),
        hasChapters || props.deps.length > 0
          ? h('div', { className: 'sw-cov-ai-pop-field' },
            h('label', { className: 'sw-cov-ai-pop-lbl' },
              '参考素材（多选，已选 ' + String(props.deps.length) + ' 项）'),
            props.deps.length > 0
              ? h('div', { className: 'sw-cov-dep-pills' },
                ...props.deps.map((depId) => {
                  const c = chapterById.get(depId)
                  const label = c != null
                    ? ((c.headingNum ? c.headingNum + ' ' : '') + c.title)
                    : depId
                  return h('span', { key: depId, className: 'sw-cov-dep-pill', title: label },
                    h('span', { className: 'sw-cov-dep-pill-txt' }, label),
                    h('button', {
                      type: 'button',
                      className: 'sw-cov-dep-pill-x',
                      title: '移除参考素材',
                      onClick: () => toggleDep(depId),
                    }, '×'),
                  )
                }),
                h('button', {
                  type: 'button',
                  className: 'sw-cov-dep-clear',
                  title: '清空已选参考素材',
                  onClick: () => props.onChangeDeps([]),
                }, '清空'),
              )
              : null,
            hasChapters
              ? h('div', { className: 'sw-cov-dep-search' },
                h('input', {
                  type: 'text',
                  className: 'sw-input',
                  value: depQuery,
                  placeholder: '搜索参考素材（按名称、编号、所属大章筛选）…',
                  onInput: (e: { target: { value: string } }) => setDepQuery(e.target.value),
                }),
                queryTokens.length > 0
                  ? h('span', { className: 'sw-cov-dep-cnt' }, String(filteredChapters.length) + '/' + String(chapters.length))
                  : null,
                depQuery !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-cov-dep-sclr',
                    title: '清空搜索',
                    onClick: () => setDepQuery(''),
                  }, '×')
                  : null,
              )
              : null,
            hasChapters
              ? h('div', { className: 'sw-cov-dep-list' },
                groupedChapters.length === 0
                  ? h('div', { className: 'sw-cov-dep-empty' }, '未找到匹配「' + depQuery.trim() + '」的参考素材')
                  : groupedChapters.map((g) => h('div', { key: g.group, className: 'sw-cov-dep-sec' },
                    h('div', { className: 'sw-cov-dep-grp' }, g.group),
                    ...g.items.map((c) => {
                      const pTitle = (c.parentTitle ?? '').trim()
                      const gTitle = (c.groupTitle ?? '').trim()
                      const showSub = pTitle !== '' && pTitle !== c.title.trim() && pTitle !== gTitle
                      const fullTip = [c.headingNum, c.title, showSub ? pTitle : ''].filter(Boolean).join(' ')
                      return h('label', {
                        key: c.id,
                        className: 'sw-cov-dep-item' + (props.deps.includes(c.id) ? ' on' : ''),
                        title: fullTip,
                      },
                        h('input', {
                          type: 'checkbox',
                          checked: props.deps.includes(c.id),
                          onChange: () => toggleDep(c.id),
                        }),
                        h('span', {
                          className: 'sw-cov-dep-dot' + (c.hasContent === true ? ' ready' : ''),
                          title: c.hasContent === true ? '已有内容' : '待生成',
                        }),
                        c.headingNum
                          ? h('span', { className: 'sw-cov-dep-num' }, c.headingNum)
                          : null,
                        h('span', { className: 'sw-cov-dep-title' }, c.title),
                        showSub
                          ? h('span', { className: 'sw-cov-dep-sub' }, '· ' + pTitle)
                          : null,
                      )
                    }),
                  )),
              )
              : null,
          )
          : null,
      ),
      h('div', { className: 'sw-cov-ai-pop-ft' },
        props.onDelete != null
          ? h('button', {
            type: 'button',
            className: 'sw-be-btn danger',
            onClick: props.onDelete,
          }, '删除此 AI段落')
          : h('span'),
        props.onGenerate != null
          ? h('button', {
            type: 'button',
            className: 'sw-btn pri sw-cov-ai-pop-gen',
            disabled: generating,
            onClick: props.onGenerate,
          },
            generating ? h('span', { className: 'sw-spin' }) : null,
            generating ? 'AI 生成中…' : (hasGeneratedText ? '重新生成' : '立即生成'),
          )
          : null,
      ),
    ),
    document.body,
  )
}
