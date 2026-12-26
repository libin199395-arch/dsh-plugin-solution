/**
 * 合稿全文预览右侧「全局批注侧栏」受控组件（从 src/client/assemblepreview.ts 抽离）：
 * 仅负责状态/来源/关键词筛选与批注卡片列表、定位/状态切换/删除确认交互壳，与主预览双向联动。
 */
import { createElement as h } from 'react'
import {
  commentSourceKey, commentSourceLabel, formatCommentDate,
  type CommentSourceFilter, type ProjectCommentView,
} from './comments-shared.js'
import { SplitModalSearchInput } from './split-modal-shell.js'
import { UiSegmented } from './ui-primitives.js'
import { UiSelectMenu, type UiSelectOption } from './ui-select-menu.js'

const COMMENT_SOURCE_OPTIONS: readonly UiSelectOption[] = [
  { value: 'all', label: '全部来源' },
  { value: 'docx_comments', label: '导入批注' },
  { value: 'inline', label: '在线批注' },
  { value: 'revision', label: '意见修订' },
]

export interface AssemblePreviewCommentsPaneProps {
  open: boolean
  drawerMode: boolean
  loading: boolean
  totalCount: number
  openCount: number
  comments: ProjectCommentView[]
  statusFilter: 'open' | 'closed' | 'all'
  onStatusFilterChange: (next: 'open' | 'closed' | 'all') => void
  sourceFilter: CommentSourceFilter
  onSourceFilterChange: (next: CommentSourceFilter) => void
  query: string
  onQueryChange: (next: string) => void
  focusedCommentKey: string
  busyKey: string
  delConfirmKey: string
  onDelConfirmKeyChange: (key: string) => void
  chapterLabelOf: (c: ProjectCommentView) => string
  canLocateComment: (c: ProjectCommentView) => boolean
  onRegisterCardRef: (key: string, el: HTMLElement | null) => void
  onSelectComment: (c: ProjectCommentView, key: string, canLocate: boolean) => void
  onLocateComment: (c: ProjectCommentView) => void
  onToggleStatus: (c: ProjectCommentView) => void
  onDeleteComment: (c: ProjectCommentView) => void
  onClose: () => void
}

/** 合稿全文预览 · 右侧全局批注侧栏（宽屏常驻、窄屏抽屉遮罩） */
export function AssemblePreviewCommentsPane(props: AssemblePreviewCommentsPaneProps): unknown {
  if (!props.open) return null
  return [
    props.drawerMode
      ? h('div', {
        key: 'ap-cmt-mask',
        className: 'sw-ap-cmt-mask',
        onClick: props.onClose,
      })
      : null,
    h('aside', {
      key: 'ap-cmt-aside',
      className: 'sw-ap-comments' + (props.drawerMode ? ' is-drawer' : ''),
      'aria-label': '全局批注侧栏',
    },
      h('div', { className: 'sw-ap-cmt-h' },
        h('span', { className: 'sw-ap-cmt-ht' }, '全局批注'),
        h('button', {
          type: 'button',
          className: 'sw-x sw-ap-cmt-close',
          title: '关闭批注侧栏',
          'aria-label': '关闭批注侧栏',
          onClick: props.onClose,
        }, '×'),
      ),
      h('div', { className: 'sw-ap-cmt-filters' },
        h(UiSegmented<'open' | 'closed' | 'all'>, {
          size: 'sm',
          block: true,
          role: 'group',
          ariaLabel: '批注处理状态筛选',
          className: 'sw-ap-cmt-seg-uip',
          value: props.statusFilter,
          options: [
            { value: 'open', label: '未处理', title: '未处理批注（' + String(props.openCount) + ' 条）' },
            { value: 'closed', label: '已处理' },
            { value: 'all', label: '全部', title: '全部批注（共 ' + String(props.totalCount) + ' 条）' },
          ],
          onChange: props.onStatusFilterChange,
        }),
        h('div', { className: 'sw-ap-cmt-frow' },
          h(UiSelectMenu, {
            className: 'sw-ap-cmt-selbtn',
            ariaLabel: '批注来源筛选',
            value: props.sourceFilter,
            menuMinWidth: 120,
            options: COMMENT_SOURCE_OPTIONS,
            onChange: (v) => props.onSourceFilterChange(v as CommentSourceFilter),
          }),
          h(SplitModalSearchInput, {
            className: 'sw-ap-cmt-search',
            inputClassName: 'sw-ap-cmt-q',
            value: props.query,
            onChange: props.onQueryChange,
            placeholder: '搜索批注/章节/作者…',
            ariaLabel: '搜索批注',
          }),
        ),
      ),
      h('div', { className: 'sw-ap-cmt-list' },
        props.loading && props.totalCount === 0
          ? h('div', { className: 'sw-ap-cmt-empty' }, '正在加载批注…')
          : props.comments.length === 0
            ? h('div', { className: 'sw-ap-cmt-empty' }, props.totalCount === 0 ? '当前项目暂无批注（可右键正文或选中文字添加）' : '当前筛选条件下没有匹配批注')
            : props.comments.map((c) => {
              const key = c.roundId + ':' + c.itemId
              const isClosed = c.status === 'closed'
              const isFocused = props.focusedCommentKey === key
              const srcKey = commentSourceKey(c)
              const srcLbl = commentSourceLabel(c)
              const dt = formatCommentDate(c.commentedAt || c.createdAt)
              const chap = props.chapterLabelOf(c)
              const canLocate = props.canLocateComment(c)
              const isBusy = props.busyKey === key
              return h('div', {
                key,
                ref: (el: HTMLElement | null) => props.onRegisterCardRef(key, el),
                className: 'sw-ap-cmt-card' + (isFocused ? ' focused' : '') + (isClosed ? ' closed' : ''),
                onClick: () => props.onSelectComment(c, key, canLocate),
              },
                h('div', { className: 'sw-ap-cmt-card-chap', title: chap }, chap),
                h('div', { className: 'sw-ap-cmt-card-meta' },
                  h('span', { className: 'sw-ucmt-src ' + srcKey }, srcLbl),
                  c.author !== '' ? h('span', { className: 'sw-ucmt-author' }, c.author) : null,
                  dt !== '' ? h('span', { className: 'sw-ucmt-date' }, dt) : null,
                  isClosed ? h('span', { className: 'sw-ucmt-st done' }, '已处理') : null,
                ),
                c.anchorQuote !== ''
                  ? h('div', { className: 'sw-ap-cmt-card-quote', title: c.anchorQuote }, c.anchorQuote)
                  : null,
                h('div', { className: 'sw-ap-cmt-card-txt' }, c.text),
                h('div', {
                  className: 'sw-ap-cmt-card-acts',
                  onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                },
                  h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    disabled: !canLocate,
                    title: canLocate ? '平滑滚动并高亮对应章节/原文' : '该批注未绑定到预览正文节点',
                    onClick: () => props.onLocateComment(c),
                  }, '定位原文'),
                  h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    disabled: isBusy,
                    onClick: () => props.onToggleStatus(c),
                  }, isClosed ? '重开' : '标为已处理'),
                  props.delConfirmKey === key
                    ? [
                      h('button', {
                        key: 'ok',
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: isBusy,
                        onClick: () => props.onDeleteComment(c),
                      }, isBusy ? '删除中…' : '确认删'),
                      h('button', {
                        key: 'no',
                        type: 'button',
                        className: 'sw-mini',
                        disabled: isBusy,
                        onClick: () => props.onDelConfirmKeyChange(''),
                      }, '取消'),
                    ]
                    : h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      disabled: isBusy,
                      onClick: () => props.onDelConfirmKeyChange(key),
                    }, '删除'),
                ),
              )
            }),
      ),
    ),
  ]
}
