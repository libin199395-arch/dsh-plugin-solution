/**
 * 全文查找替换弹窗与文本偏移/替换辅助函数（从 src/client/index.ts 第二阶段拆出）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiPost } from './http.js'
import { HScrollBar, InfoHelpButton, STAGE_TEXT, Sheet, type Node } from './ui-shared.js'
import { displayHeadingNum } from './work-tree.js'
import { VersionNoteModal } from './version-note.js'
import { SvgEditorModal } from './svg-editor.js'
import type { SearchReplaceResult, SearchResult, SearchResultItem, SearchSnippet } from '../search.js'

export type ActiveSearch = {
  query: string
  caseSensitive: boolean
  targetOccurrence: number
  /** 递增序号：同一节点再点不同片段时也能触发重新定位滚动 */
  seq: number
}

export const SEARCH_STATUS_TEXT: Record<string, string> = {
  planned: '待生成',
  ready: '就绪',
  doing: '生成中',
  blocked: '阻塞',
  done: '已生成',
  canceled: '已取消',
}

const SNIP_KIND_META: Record<NonNullable<SearchSnippet['blockKind']>, { label: string; cls: string }> = {
  paragraph: { label: '正文', cls: 'is-para' },
  table: { label: '表格', cls: 'is-tbl' },
  heading: { label: '标题', cls: 'is-head' },
  caption: { label: '图表注', cls: 'is-cap' },
  list: { label: '列表', cls: 'is-list' },
  svg: { label: 'SVG 图', cls: 'is-svg' },
}

/** 在纯文本中对全部非重叠关键词渲染 `<mark className="sw-hit">` 高亮（用于标题命中） */
function renderHighlightedText(text: string, query: string, caseSensitive: boolean, keyPrefix: string): unknown {
  const hits = findAllMatchOffsets(text, query, caseSensitive)
  if (hits.length === 0) return text
  const out: unknown[] = []
  let pos = 0
  hits.forEach(([s, e], i) => {
    if (s > pos) out.push(text.slice(pos, s))
    out.push(h('mark', { key: keyPrefix + '-' + String(i), className: 'sw-hit' }, text.slice(s, e)))
    pos = e
  })
  if (pos < text.length) out.push(text.slice(pos))
  return out
}

/** 在正文草稿中查找所有非重叠字面量匹配区间 [start, end] */
export function findAllMatchOffsets(text: string, query: string, caseSensitive: boolean): Array<[number, number]> {
  if (text === '' || query === '') return []
  const hay = caseSensitive ? text : text.toLowerCase()
  const needle = caseSensitive ? query : query.toLowerCase()
  if (needle === '') return []
  const out: Array<[number, number]> = []
  let pos = 0
  while (pos <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, pos)
    if (idx === -1) break
    out.push([idx, idx + needle.length])
    pos = idx + needle.length
  }
  return out
}

/** 纯字面量全部替换（不把 replacement 里的 $& / $1 当特殊符） */
export function replaceAllLiteral(text: string, query: string, replacement: string, caseSensitive: boolean): { next: string; count: number } {
  const hits = findAllMatchOffsets(text, query, caseSensitive)
  if (hits.length === 0) return { next: text, count: 0 }
  const parts: string[] = []
  let pos = 0
  for (const [s, e] of hits) {
    parts.push(text.slice(pos, s), replacement)
    pos = e
  }
  parts.push(text.slice(pos))
  return { next: parts.join(''), count: hits.length }
}

/** 将 <textarea> 滚动到指定字符偏移量，尽量使其位于可视区居中（用隐藏镜像容器精确测量折行高度） */
export function scrollTextareaToOffset(ta: HTMLTextAreaElement, offset: number): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  const clamped = Math.max(0, Math.min(offset, ta.value.length))
  try {
    const cs = window.getComputedStyle(ta)
    const lhRaw = Number.parseFloat(cs.lineHeight)
    const fsRaw = Number.parseFloat(cs.fontSize) || 14
    const lh = Number.isFinite(lhRaw) ? lhRaw : fsRaw * 1.5
    const mirror = document.createElement('div')
    mirror.style.position = 'fixed'
    mirror.style.visibility = 'hidden'
    mirror.style.pointerEvents = 'none'
    mirror.style.top = '-9999px'
    mirror.style.left = '-9999px'
    mirror.style.overflow = 'hidden'
    mirror.style.boxSizing = 'border-box'
    mirror.style.width = String(ta.clientWidth) + 'px'
    mirror.style.paddingTop = cs.paddingTop
    mirror.style.paddingRight = cs.paddingRight
    mirror.style.paddingBottom = cs.paddingBottom
    mirror.style.paddingLeft = cs.paddingLeft
    mirror.style.fontFamily = cs.fontFamily
    mirror.style.fontSize = cs.fontSize
    mirror.style.fontWeight = cs.fontWeight
    mirror.style.fontStyle = cs.fontStyle
    mirror.style.lineHeight = cs.lineHeight
    mirror.style.letterSpacing = cs.letterSpacing
    mirror.style.tabSize = cs.tabSize
    mirror.style.whiteSpace = 'pre-wrap'
    mirror.style.wordWrap = 'break-word'
    mirror.style.overflowWrap = 'break-word'
    mirror.appendChild(document.createTextNode(ta.value.slice(0, clamped)))
    const marker = document.createElement('span')
    marker.textContent = '\u200b'
    mirror.appendChild(marker)
    document.body.appendChild(mirror)
    const markerTop = marker.offsetTop
    document.body.removeChild(mirror)
    const target = Math.max(0, markerTop - ta.clientHeight / 2 + lh / 2)
    const maxScroll = Math.max(0, ta.scrollHeight - ta.clientHeight)
    ta.scrollTop = Math.min(target, maxScroll)
  } catch {
    let lines = 0
    for (let i = 0; i < clamped; i += 1) {
      if (ta.value.charCodeAt(i) === 10) lines += 1
    }
    const target = Math.max(0, lines * 22 - ta.clientHeight / 2)
    ta.scrollTop = Math.min(target, Math.max(0, ta.scrollHeight - ta.clientHeight))
  }
}


export function ProjectSearchModal(props: {
  dir: string
  query: string
  caseSensitive: boolean
  contentOnly: boolean
  includeSvg?: boolean
  replaceMode: boolean
  focusTrigger?: { mode: 'search' | 'replace'; seq: number }
  result: SearchResult | null
  busy: boolean
  err: string
  nodeById: ReadonlyMap<string, Node>
  headingNums?: Record<string, string>
  onQueryChange: (q: string) => void
  onCaseChange: (v: boolean) => void
  onContentOnlyChange: (v: boolean) => void
  onIncludeSvgChange?: (v: boolean) => void
  onReplaceModeChange?: (v: boolean) => void
  onResult: (r: SearchResult | null, err: string, busy: boolean) => void
  onAfterReplace: () => void
  toast: (s: string) => void
  onPick: (item: SearchResultItem, occurrence: number) => void
  onClose: () => void
}): unknown {
  const includeSvg = props.includeSvg !== false
  const inputRef = useRef<HTMLInputElement | null>(null)
  const replaceInputRef = useRef<HTMLInputElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedWithResultRef = useRef(
    props.result != null && props.result.query === props.query.trim() && props.query.trim() !== '',
  )
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [replaceText, setReplaceText] = useState('')
  const [keepConfirmed, setKeepConfirmed] = useState(false)
  const [replaceSvg, setReplaceSvg] = useState(false)
  const [svgEditTarget, setSvgEditTarget] = useState<{ rel: string; nodeId: string } | null>(null)
  const [svgMediaRev, setSvgMediaRev] = useState(0)
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [confirmTarget, setConfirmTarget] = useState<{ unitIds: string[]; matchCount: number; singleTitle?: string } | null>(null)
  const [replaceBusy, setReplaceBusy] = useState(false)
  const [replaceErr, setReplaceErr] = useState('')
  const [receipt, setReceipt] = useState<SearchReplaceResult | null>(null)

  const isItemDoing = (item: SearchResultItem): boolean => {
    const live = props.nodeById.get(item.id)
    return item.status === 'doing' || live?.stage === 'writing'
  }
  const itemTextMatchCount = (item: SearchResultItem): number => item.textMatchCount ?? item.matchCount
  const itemSvgMatchCount = (item: SearchResultItem): number => item.svgMatchCount ?? 0
  const itemReplaceableCount = (item: SearchResultItem): number =>
    replaceSvg ? (itemTextMatchCount(item) + itemSvgMatchCount(item)) : itemTextMatchCount(item)
  const isItemSvgOnly = (item: SearchResultItem): boolean =>
    itemTextMatchCount(item) === 0 && itemSvgMatchCount(item) > 0
  const isItemReplaceable = (item: SearchResultItem): boolean =>
    itemReplaceableCount(item) > 0 && !isItemDoing(item)

  // 打开时自动聚焦输入框（Sheet 的 useEffect 先聚焦标题，这里紧跟聚焦输入框）
  useEffect(() => {
    const focusTarget = (): void => {
      if (props.replaceMode && props.query.trim() !== '' && replaceInputRef.current != null) {
        replaceInputRef.current.focus()
        replaceInputRef.current.select()
      } else {
        inputRef.current?.focus()
      }
    }
    focusTarget()
    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(focusTarget)
      : 0
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
    }
  }, [])

  // 弹窗已打开时再次按 Ctrl+F / Ctrl+H，切焦点到对应输入框
  useEffect(() => {
    if (props.focusTrigger == null || props.focusTrigger.seq === 0) return
    const mode = props.focusTrigger.mode
    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => {
        if (mode === 'replace' && replaceInputRef.current != null) {
          replaceInputRef.current.focus()
          replaceInputRef.current.select()
        } else {
          inputRef.current?.focus()
          inputRef.current?.select()
        }
      })
      : 0
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
    }
  }, [props.focusTrigger?.seq])

  // 结果或「同步替换 SVG」选项变化时重置确认条，并默认全选可替换节点
  useEffect(() => {
    setExpanded({})
    setConfirmTarget(null)
    const nextSel: Record<string, boolean> = {}
    if (props.result != null) {
      for (const item of props.result.items) {
        if (isItemReplaceable(item)) nextSel[item.id] = true
      }
    }
    setSelected(nextSel)
  }, [props.result, replaceSvg])

  const runSearch = async (qRaw: string, cs: boolean, co: boolean, incSvg: boolean): Promise<void> => {
    if (timerRef.current != null) { clearTimeout(timerRef.current); timerRef.current = null }
    if (abortRef.current != null) { abortRef.current.abort(); abortRef.current = null }
    const q = qRaw.trim()
    if (q === '') {
      props.onResult(null, '', false)
      return
    }
    const ac = new AbortController()
    abortRef.current = ac
    props.onResult(props.result, '', true)
    try {
      const qs = 'dialog=' + encodeURIComponent(props.dir)
        + '&q=' + encodeURIComponent(q)
        + (cs ? '&caseSensitive=1' : '')
        + (co ? '&contentOnly=1' : '')
        + (incSvg ? '&includeSvg=1' : '&includeSvg=0')
      const r = await fetch(API + '/search?' + qs, { signal: ac.signal })
      if (ac.signal.aborted) return
      const j = await r.json() as SearchResult & { ok?: boolean; error?: string }
      if (ac.signal.aborted) return
      if (!r.ok || j.ok !== true) {
        props.onResult(null, String(j.error ?? ('搜索失败（HTTP ' + String(r.status) + '）')), false)
        return
      }
      props.onResult({
        query: j.query,
        totalNodes: j.totalNodes,
        totalMatches: j.totalMatches,
        skippedBinary: j.skippedBinary,
        truncated: j.truncated,
        items: Array.isArray(j.items) ? j.items : [],
      }, '', false)
    } catch (e) {
      if (ac.signal.aborted || (e as { name?: string })?.name === 'AbortError') return
      props.onResult(null, e instanceof Error ? e.message : String(e), false)
    }
  }

  // 250ms 防抖自动请求；重新展开且已有对应结果时跳过首轮重复拉取
  useEffect(() => {
    if (mountedWithResultRef.current) {
      mountedWithResultRef.current = false
      return
    }
    if (timerRef.current != null) { clearTimeout(timerRef.current); timerRef.current = null }
    if (abortRef.current != null) { abortRef.current.abort(); abortRef.current = null }
    if (props.query.trim() === '') {
      props.onResult(null, '', false)
      return
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      void runSearch(props.query, props.caseSensitive, props.contentOnly, includeSvg)
    }, 250)
    return () => {
      if (timerRef.current != null) { clearTimeout(timerRef.current); timerRef.current = null }
      if (abortRef.current != null) { abortRef.current.abort(); abortRef.current = null }
    }
  }, [props.dir, props.query, props.caseSensitive, props.contentOnly, includeSvg])

  const res = props.result
  const trimmed = props.query.trim()
  const replaceableItems = res != null ? res.items.filter((it) => isItemReplaceable(it)) : []
  const selectedItems = replaceableItems.filter((it) => selected[it.id] === true)
  const selectedMatchTotal = selectedItems.reduce((sum, it) => sum + itemReplaceableCount(it), 0)
  const allReplaceableSelected = replaceableItems.length > 0 && selectedItems.length === replaceableItems.length

  const toggleSelectAll = (): void => {
    setConfirmTarget(null)
    if (allReplaceableSelected) {
      setSelected({})
    } else {
      const next: Record<string, boolean> = {}
      for (const it of replaceableItems) next[it.id] = true
      setSelected(next)
    }
  }

  const doReplace = async (unitIds: string[], note: string): Promise<void> => {
    if (replaceBusy || unitIds.length === 0) return
    const q = (res?.query ?? props.query).trim()
    if (q === '') return
    setReplaceBusy(true)
    setReplaceErr('')
    setReceipt(null)
    try {
      const trimmedNote = note.trim()
      const j = await apiPost<SearchReplaceResult & { ok?: boolean; error?: string }>(API + '/search/replace', {
        dialog: props.dir,
        query: q,
        replacement: replaceText,
        caseSensitive: props.caseSensitive,
        unitIds,
        keepConfirmed,
        ...(replaceSvg ? { includeSvg: true } : {}),
        ...(trimmedNote !== '' ? { note: trimmedNote } : {}),
      })
      if (j.ok !== true) {
        setConfirmTarget(null)
        setReplaceErr(String(j.error ?? '替换失败'))
        return
      }
      setConfirmTarget(null)
      setReceipt(j)
      const msg = j.replacedNodes > 0
        ? '已替换 ' + String(j.replacedNodes) + ' 个节点（共 ' + String(j.replacedCount) + ' 处），均已归档新版本'
          + (j.skipped.length > 0 ? '；跳过 ' + String(j.skipped.length) + ' 个节点' : '')
        : '没有节点被替换' + (j.skipped.length > 0 ? '（跳过 ' + String(j.skipped.length) + ' 个节点）' : '')
      props.toast(msg)
      props.onAfterReplace()
      void runSearch(props.query, props.caseSensitive, props.contentOnly, includeSvg)
    } catch (e) {
      setConfirmTarget(null)
      setReplaceErr(e instanceof Error ? e.message : String(e))
    } finally {
      setReplaceBusy(false)
    }
  }

  return h(Sheet, {
    key: 'project-search',
    title: props.replaceMode ? '替换项目内容' : '查找项目内容',
    wide: true,
    className: 'sw-sheet-search',
    headLeft: props.onReplaceModeChange != null
      ? h('div', { className: 'sw-seg sw-search-modeseg', role: 'tablist', 'aria-label': '查找或替换模式' },
        h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': !props.replaceMode,
          className: !props.replaceMode ? 'on' : undefined,
          onClick: () => {
            setConfirmTarget(null)
            props.onReplaceModeChange?.(false)
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => inputRef.current?.focus())
          },
        }, '查找'),
        h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': props.replaceMode,
          className: props.replaceMode ? 'on' : undefined,
          onClick: () => {
            setConfirmTarget(null)
            props.onReplaceModeChange?.(true)
            if (typeof requestAnimationFrame === 'function') {
              requestAnimationFrame(() => {
                if (props.query.trim() !== '' && replaceInputRef.current != null) replaceInputRef.current.focus()
                else inputRef.current?.focus()
              })
            }
          },
        }, '替换'),
      )
      : null,
    headAction: h(InfoHelpButton, {
      title: '查找与替换说明',
      items: [
        '仅查找/替换各章节当前版本（不改动历史版本）。',
        '快捷键：Ctrl+F 打开查找 · Ctrl+H 打开替换。',
        '替换后自动归档为新版本；默认会取消已确认节点的确认状态（勾选「已确认节点保持确认状态」可保留），随时可在版本管理中对比或回滚。',
      ],
    }),
    onClose: props.onClose,
  },
    h('div', { className: 'sw-search-wrap' },
      h('div', { className: 'sw-search-bar' },
        h('span', { className: 'sw-search-lbl' }, '查找'),
        h('div', { className: 'sw-search-inwrap' },
          h('input', {
            ref: inputRef,
            type: 'text',
            className: 'sw-search-in',
            value: props.query,
            placeholder: props.replaceMode ? '输入要替换的关键词，回车立即检索…' : '输入关键词查找章节标题与当前版本正文，回车立即查找…',
            'aria-label': '查找项目节点内容',
            onInput: (e: { target: { value: string } }) => {
              setReceipt(null)
              setConfirmTarget(null)
              props.onQueryChange(e.target.value)
            },
            onKeyDown: (e: { key: string; preventDefault(): void }) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void runSearch(props.query, props.caseSensitive, props.contentOnly, includeSvg)
              }
            },
          }),
          props.query !== ''
            ? h('button', {
              type: 'button',
              className: 'sw-search-clr',
              title: '清空查找词',
              'aria-label': '清空查找词',
              onClick: () => {
                setReceipt(null)
                setConfirmTarget(null)
                props.onQueryChange('')
                props.onResult(null, '', false)
                inputRef.current?.focus()
              },
            }, '×')
            : null,
        ),
      ),
      props.replaceMode
        ? h('div', { className: 'sw-search-repbar' },
          h('span', { className: 'sw-search-lbl' }, '替换'),
          h('div', { className: 'sw-search-inwrap' },
            h('input', {
              ref: replaceInputRef,
              type: 'text',
              className: 'sw-search-in',
              value: replaceText,
              placeholder: '替换为…（留空表示删除该词，按字面量替换）',
              'aria-label': '替换为',
              onInput: (e: { target: { value: string } }) => {
                setConfirmTarget(null)
                setReplaceText(e.target.value)
              },
            }),
            replaceText !== ''
              ? h('button', {
                type: 'button',
                className: 'sw-search-clr',
                title: '清空替换内容',
                'aria-label': '清空替换内容',
                onClick: () => {
                  setConfirmTarget(null)
                  setReplaceText('')
                  replaceInputRef.current?.focus()
                },
              }, '×')
              : null,
          ),
        )
        : null,
      h(HScrollBar, {
        className: 'sw-search-opts-scroll',
        innerClassName: 'sw-search-opts',
        size: 'none',
        fadeBg: '#ffffff',
      },
        h('div', { className: 'sw-search-opts-l' },
          h('label', { className: 'sw-search-opt', title: '开启后按字母大小写精确匹配' },
            h('input', {
              type: 'checkbox',
              checked: props.caseSensitive,
              onChange: () => props.onCaseChange(!props.caseSensitive),
            }),
            '区分大小写',
          ),
          h('label', { className: 'sw-search-opt', title: '开启后只匹配当前版本正文，不匹配章节标题' },
            h('input', {
              type: 'checkbox',
              checked: props.contentOnly,
              onChange: () => props.onContentOnlyChange(!props.contentOnly),
            }),
            '仅搜正文',
          ),
          h('label', { className: 'sw-search-opt', title: '同时检索章节产物及正文引用 SVG 图片内的可见文字' },
            h('input', {
              type: 'checkbox',
              checked: includeSvg,
              onChange: () => props.onIncludeSvgChange?.(!includeSvg),
            }),
            '含 SVG 图文字',
          ),
        ),
        res != null || props.busy
          ? h('div', { className: 'sw-search-stat' },
            res != null
              ? h('span', null,
                '找到 ' + String(res.totalNodes) + ' 个章节，共 ' + String(res.totalMatches) + ' 处命中'
                + (res.truncated ? ' · 仅显示前 ' + String(res.items.length) + ' 个章节' : ''),
              )
              : null,
            res != null && res.skippedBinary > 0
              ? h('span', { className: 'sw-dim' }, '· 已忽略 ' + String(res.skippedBinary) + ' 个非文本附件')
              : null,
            props.busy ? h('span', { className: 'sw-dim' }, '搜索中…') : null,
          )
          : null,
      ),
      props.err !== ''
        ? h('div', { className: 'sw-err', role: 'alert' }, props.err)
        : null,
      replaceErr !== ''
        ? h('div', { className: 'sw-err', role: 'alert' }, '替换失败：' + replaceErr)
        : null,
      receipt != null
        ? h('div', { className: 'sw-rep-receipt', role: 'status' },
          h('span', null,
            '替换完成：共更新 ' + String(receipt.replacedNodes) + ' 个章节（' + String(receipt.replacedCount) + ' 处），均已归档新版本。'
            + (receipt.skipped.length > 0
              ? ' 跳过 ' + String(receipt.skipped.length) + ' 个章节：'
                + receipt.skipped.slice(0, 3).map((s) => s.id + '（' + s.reason + '）').join('、')
                + (receipt.skipped.length > 3 ? ' 等' : '')
              : ''),
          ),
          h('span', { className: 'sw-grow' }),
          h('button', { type: 'button', className: 'sw-mini', onClick: () => setReceipt(null) }, '知道了'),
        )
        : null,
      props.replaceMode && res != null && res.items.length > 0
        ? h('div', { className: 'sw-search-reptools' },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: replaceableItems.length === 0 || replaceBusy,
            onClick: toggleSelectAll,
          }, allReplaceableSelected ? '取消全选' : '全选可替换（' + String(replaceableItems.length) + '）'),
          h('label', {
            className: 'sw-search-opt',
            title: '默认不勾选以避免误改图面排版；勾选后将同步替换 SVG 图内可见文字并归档新版本',
          },
            h('input', {
              type: 'checkbox',
              checked: replaceSvg,
              disabled: replaceBusy,
              onChange: () => {
                setConfirmTarget(null)
                setReplaceSvg((v) => !v)
              },
            }),
            '同步替换 SVG 图内文字',
          ),
          h('label', {
            className: 'sw-search-opt',
            title: '默认不勾选：替换后原本已确认的节点会取消确认（需重新确认）；勾选后原本已确认的节点将保持已确认状态并指向新版本',
          },
            h('input', {
              type: 'checkbox',
              checked: keepConfirmed,
              disabled: replaceBusy,
              onChange: () => setKeepConfirmed((v) => !v),
            }),
            '已确认节点保持确认状态',
          ),
        )
        : null,
      h('div', { className: 'sw-search-list' },
        trimmed === ''
          ? h('div', { className: 'sw-search-empty' }, '输入关键词后将自动搜索当前项目所有章节的当前版本正文与标题（Esc 关闭）')
          : res == null
            ? (props.busy ? null : h('div', { className: 'sw-search-empty' }, '按回车或稍候查看搜索结果'))
            : res.items.length === 0
              ? h('div', { className: 'sw-search-empty' }, '未找到包含“' + res.query + '”的当前版本内容')
              : res.items.map((item: SearchResultItem) => {
                const live = props.nodeById.get(item.id)
                const doing = isItemDoing(item)
                const svgOnlyLocked = props.replaceMode && !replaceSvg && isItemSvgOnly(item)
                const repCount = itemReplaceableCount(item)
                const canReplace = isItemReplaceable(item)
                const badgeText = live != null
                  ? (live.stageText ?? STAGE_TEXT[live.stage])
                  : (SEARCH_STATUS_TEXT[item.status] ?? item.status)
                const isExp = expanded[item.id] === true
                const shown: SearchSnippet[] = isExp ? item.snippets : item.snippets.slice(0, 3)
                const restCount = item.snippets.length - shown.length
                const modTrim = item.moduleName.trim()
                const titleTrim = item.title.trim()
                const showMod = modTrim !== '' && modTrim !== titleTrim
                const rawNum = props.headingNums?.[item.id]
                const hnum = displayHeadingNum(rawNum, item.title, rawNum != null && !rawNum.includes('.'))
                const titleNode = item.titleMatched && res != null
                  ? renderHighlightedText(item.title, res.query, props.caseSensitive, 'th-' + item.id)
                  : item.title
                return h('div', { key: item.id, className: 'sw-search-card' + (svgOnlyLocked ? ' is-svgonly' : '') },
                  h('div', {
                    className: 'sw-search-card-h',
                    title: '点击定位到章节「' + item.title + '」',
                    onClick: () => props.onPick(item, 0),
                  },
                    props.replaceMode
                      ? h('input', {
                        type: 'checkbox',
                        className: 'sw-search-card-chk',
                        checked: canReplace && selected[item.id] === true,
                        disabled: !canReplace || replaceBusy,
                        title: doing
                          ? '章节正在生成中，禁止替换'
                          : svgOnlyLocked
                            ? '仅 SVG 图内命中，勾选「同步替换 SVG 图内文字」或点编辑 SVG 处理'
                            : item.matchCount === 0
                              ? '仅标题命中，正文无可替换内容'
                              : '勾选参与批量替换',
                        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                        onChange: (e: { stopPropagation(): void; target: { checked: boolean } }) => {
                          e.stopPropagation()
                          setConfirmTarget(null)
                          setSelected((prev) => ({ ...prev, [item.id]: e.target.checked }))
                        },
                      })
                      : null,
                    h('span', { className: 'sw-search-card-t' },
                      h('span', { className: 'sw-search-card-main' },
                        hnum !== '' ? h('span', { className: 'sw-hnum' }, hnum) : null,
                        titleNode,
                      ),
                      showMod
                        ? h('span', { className: 'sw-search-card-mod', title: '所属章节：' + modTrim }, modTrim)
                        : null,
                    ),
                    h('span', { className: 'sw-search-card-st ' + item.status }, badgeText),
                    h('span', { className: 'sw-search-card-cnt' },
                      item.matchCount > 0 ? String(item.matchCount) + ' 处' : '标题',
                    ),
                    props.replaceMode
                      ? h('button', {
                        type: 'button',
                        className: 'sw-mini sw-search-onebtn',
                        disabled: !canReplace || replaceBusy,
                        title: doing
                          ? '正在生成中，不可替换'
                          : svgOnlyLocked
                            ? '仅 SVG 图内命中，勾选「同步替换 SVG 图内文字」或点编辑 SVG 处理'
                            : repCount === 0
                              ? '仅标题命中，正文无匹配项'
                              : '仅替换本节的 ' + String(repCount) + ' 处命中',
                        onClick: (e: { stopPropagation(): void }) => {
                          e.stopPropagation()
                          setReplaceErr('')
                          setConfirmTarget({ unitIds: [item.id], matchCount: repCount, singleTitle: item.title })
                        },
                      }, '仅替换本节')
                      : null,
                  ),
                  svgOnlyLocked
                    ? h('div', { className: 'sw-search-svgonly-hint' },
                      '仅 SVG 图内命中，勾选「同步替换 SVG 图内文字」或点编辑 SVG 处理',
                    )
                    : null,
                  shown.length > 0
                    ? h('div', { className: 'sw-search-snips' },
                      shown.map((s) => {
                        const isSvg = s.source === 'svg' || s.blockKind === 'svg'
                        const kindMeta = SNIP_KIND_META[isSvg ? 'svg' : (s.blockKind ?? 'paragraph')]
                        const showRepDiff = props.replaceMode && (!isSvg || replaceSvg)
                        return h('div', {
                          key: item.id + '-' + String(s.occurrence),
                          role: 'button',
                          tabIndex: 0,
                          className: 'sw-search-snip' + (isSvg ? ' is-svg' : ''),
                          title: isSvg
                            ? '点击查看节点 · SVG 图 ' + (s.svgName ?? s.svgRel ?? '')
                            : '点击定位到该处内容',
                          onClick: () => props.onPick(item, isSvg ? 0 : s.occurrence),
                          onKeyDown: (e: { key: string; preventDefault(): void }) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              props.onPick(item, isSvg ? 0 : s.occurrence)
                            }
                          },
                        },
                          h('span', { className: 'sw-search-kind ' + kindMeta.cls }, kindMeta.label),
                          isSvg && (s.svgName ?? '') !== ''
                            ? h('span', { className: 'sw-search-svgfile', title: s.svgRel ?? s.svgName ?? '' }, s.svgName)
                            : null,
                          h('span', { className: 'sw-search-txt' },
                            s.clippedBefore === true ? h('span', { className: 'sw-search-ell' }, '…') : null,
                            s.before,
                            showRepDiff
                              ? [
                                h('del', { key: 'd', className: 'sw-rep-del' }, s.match),
                                h('span', { key: 'a', className: 'sw-rep-arrow', 'aria-hidden': 'true' }, '→'),
                                h('ins', { key: 'i', className: 'sw-rep-ins' + (replaceText === '' ? ' empty' : '') },
                                  replaceText === '' ? '删除' : replaceText),
                              ]
                              : h('mark', { className: 'sw-hit' }, s.match),
                            s.after,
                            s.clippedAfter === true ? h('span', { className: 'sw-search-ell' }, '…') : null,
                          ),
                          isSvg && s.svgRel != null && s.svgRel !== ''
                            ? h('button', {
                              type: 'button',
                              className: 'sw-mini sw-search-svgedit',
                              title: '打开内置 SVG 编辑器修改此图',
                              onClick: (e: { stopPropagation(): void }) => {
                                e.stopPropagation()
                                setSvgEditTarget({ rel: s.svgRel!, nodeId: item.id })
                              },
                            }, '编辑 SVG')
                            : null,
                        )
                      }),
                      restCount > 0
                        ? h('button', {
                          type: 'button',
                          className: 'sw-search-more',
                          onClick: () => setExpanded((m) => ({ ...m, [item.id]: true })),
                        }, '展开其余 ' + String(restCount) + ' 处')
                        : null,
                    )
                    : null,
                )
              }),
      ),
      props.replaceMode && confirmTarget != null
        ? h(VersionNoteModal, {
          title: confirmTarget.singleTitle != null
            ? '替换「' + confirmTarget.singleTitle + '」'
            : '批量替换 ' + String(confirmTarget.unitIds.length) + ' 个节点',
          sub: '共 ' + String(confirmTarget.matchCount) + ' 处命中，替换后将各归档一条新版本'
            + (keepConfirmed ? '；已确认节点将保持确认状态' : '；已确认节点将取消确认'),
          defaultNote: '全局替换：“' + (res?.query ?? props.query).trim() + '” → “' + replaceText + '”',
          busy: replaceBusy,
          onConfirm: (note: string) => { void doReplace(confirmTarget.unitIds, note) },
          onCancel: () => { if (!replaceBusy) setConfirmTarget(null) },
        })
        : null,
      props.replaceMode
        ? h('div', { className: 'sw-rep-foot' },
          h('span', { className: 'sw-hint' }, '仅替换所选节点正文当前版本，不改动节点标题与历史版本。'),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: selectedItems.length === 0 || replaceBusy || props.busy || trimmed === '',
            onClick: () => {
              setReplaceErr('')
              setConfirmTarget({
                unitIds: selectedItems.map((it) => it.id),
                matchCount: selectedMatchTotal,
              })
            },
          }, '替换已选 ' + String(selectedItems.length) + ' 个节点（共 ' + String(selectedMatchTotal) + ' 处）'),
        )
        : null,
      svgEditTarget != null
        ? h(SvgEditorModal, {
          dir: props.dir,
          rel: svgEditTarget.rel,
          nodeId: svgEditTarget.nodeId,
          rev: svgMediaRev,
          toast: props.toast,
          onSaved: () => {
            setSvgMediaRev((v) => v + 1)
            setSvgEditTarget(null)
            props.onAfterReplace()
            void runSearch(props.query, props.caseSensitive, props.contentOnly, includeSvg)
          },
          onClose: () => setSvgEditTarget(null),
        })
        : null,
    ),
  )
}
