/**
 * 合稿全文预览右侧「全局批注侧栏」受控组件（从 src/client/assemblepreview.ts 抽离）：
 * 仅负责状态/来源/关键词筛选与批注卡片列表、定位/状态切换/删除确认交互壳，与主预览双向联动。
 */
import { createElement as h } from 'react'
import {
  commentSourceKey, commentSourceLabel, formatCommentDate,
  type CommentSourceFilter, type ProjectCommentView,
} from './comments-shared.js'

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
        h('span', { className: 'sw-ap-cmt-ht' },
          '全局批注（未处理 ' + String(props.openCount) + ' / 共 ' + String(props.totalCount) + '）'),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          title: '关闭批注侧栏',
          'aria-label': '关闭批注侧栏',
          onClick: props.onClose,
        }, '×'),
      ),
      h('div', { className: 'sw-ap-cmt-filters' },
        h('div', { className: 'sw-ap-cmt-seg', role: 'group', 'aria-label': '批注处理状态筛选' },
          (['open', 'closed', 'all'] as const).map((stKey) => h('button', {
            key: stKey,
            type: 'button',
            className: 'sw-ap-cmt-seg-b' + (props.statusFilter === stKey ? ' on' : ''),
            onClick: () => props.onStatusFilterChange(stKey),
          }, stKey === 'open' ? '未处理' : stKey === 'closed' ? '已处理' : '全部')),
        ),
        h('div', { className: 'sw-ap-cmt-frow' },
          h('select', {
            className: 'sw-ap-cmt-sel',
            'aria-label': '批注来源筛选',
            value: props.sourceFilter,
            onChange: (e: { target: { value: string } }) => props.onSourceFilterChange(e.target.value as CommentSourceFilter),
          },
            h('option', { value: 'all' }, '全部来源'),
            h('option', { value: 'docx_comments' }, '导入批注'),
            h('option', { value: 'inline' }, '在线批注'),
            h('option', { value: 'revision' }, '意见修订'),
          ),
          h('input', {
            type: 'text',
            className: 'sw-ap-cmt-q',
            placeholder: '搜索批注/章节/作者…',
            value: props.query,
            onInput: (e: { target: { value: string } }) => props.onQueryChange(e.target.value),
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
