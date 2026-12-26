/**
 * 版本差异对比弹窗分层顶栏组件（`VersionDiffModalHeader`）：
 *  - 第 1 行主栏（`.sw-rl-h-main`）：单行省略标题 + 右上角固定动作组 `.sw-rl-h-right`（编辑 / ? / 全屏 / ×），
 *    任意视口宽度下 `?` 与 `×` 死锁右上角、绝不掉行；
 *  - 第 2 行导航与筛选条（`.sw-rl-h-nav`）：基于 `HScrollBar` 的单行左对齐横滑条（`data-sw-no-swipe-back="1"`），
 *    依次排列「↑ 上一处 / ↓ 下一处 / 第 X/Y 处 / 只看变化段落 / 变更统计」，避免窄屏多行堆叠挤压正文。
 */
import { createElement as h, useEffect, useState } from 'react'
import { HScrollBar, InfoHelpButton } from './ui-shared.js'
import { renderFullscreenSvgIcon } from './version-svg-preview.js'

/** 轻量媒体查询监听 Hook（供矮屏横屏等响应式视口判定复用） */
export function useMediaQueryMatch(query: string): boolean {
  const [matched, setMatched] = useState<boolean>(() => {
    try { return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches } catch { return false }
  })
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(query)
    const sync = (): void => setMatched(mq.matches)
    sync()
    window.addEventListener('resize', sync)
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', sync)
    else (mq as unknown as { addListener?: (fn: () => void) => void }).addListener?.(sync)
    return () => {
      window.removeEventListener('resize', sync)
      if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', sync)
      else (mq as unknown as { removeListener?: (fn: () => void) => void }).removeListener?.(sync)
    }
  }, [query])
  return matched
}

export interface VersionDiffModalHeaderProps {
  title: unknown
  sub?: unknown
  summary: string
  approximate?: boolean
  diffCount: number
  activeDiffIdx: number
  onJump: (delta: -1 | 1) => void
  showSame: boolean
  canToggleShowSame: boolean
  onToggleShowSame: () => void
  editButton?: unknown
  extraAction?: unknown
  fullscreen?: boolean
  onToggleFullscreen?: () => void
  onClose: () => void
}

export function VersionDiffModalHeader(props: VersionDiffModalHeaderProps): unknown {
  const hasNav = props.diffCount >= 1 || props.canToggleShowSame || props.summary !== '' || props.approximate === true
  return h('div', { className: 'sw-sheet-h sw-rl-compact-h sw-rl-hdr' },
    h('div', { className: 'sw-rl-h-main' },
      h('span', {
        className: 'sw-sheet-t',
        title: typeof props.title === 'string' ? props.title : undefined,
      }, props.title),
      props.sub != null && props.sub !== ''
        ? h('span', { className: 'sw-sheet-s' }, props.sub)
        : null,
      h('div', { className: 'sw-rl-h-right' },
        props.extraAction ?? null,
        props.editButton ?? null,
        h(InfoHelpButton, {
          title: '版本对比说明',
          items: [
            { label: '差异色标', value: '红底删除线 = 旧版删改；蓝底 = 新版新增；黄底标签 = 格式变更' },
            '默认采用所见即所得渲染对照；右侧为当前最新版本时，可点右上角「编辑」在统一编辑器中修改并归档新版本。',
          ],
        }),
        props.onToggleFullscreen != null
          ? h('button', {
            type: 'button',
            className: 'sw-imp-fsbtn' + (props.fullscreen === true ? ' on' : ''),
            title: props.fullscreen === true ? '退出全屏 (Esc)' : '全屏对比',
            'aria-label': props.fullscreen === true ? '退出全屏 (Esc)' : '全屏对比',
            'aria-pressed': props.fullscreen === true,
            onClick: props.onToggleFullscreen,
          }, renderFullscreenSvgIcon(props.fullscreen === true))
          : null,
        h('button', {
          type: 'button',
          className: 'sw-x',
          title: '关闭',
          'aria-label': '关闭',
          onClick: props.onClose,
        }, '×'),
      ),
    ),
    hasNav
      ? h('div', { className: 'sw-rl-h-nav', 'data-sw-no-swipe-back': '1' },
        h(HScrollBar, {
          className: 'sw-rl-h-nav-hs',
          innerClassName: 'sw-rl-h-nav-in',
          size: 'sub',
          fadeBg: 'var(--sw-modal-bg, #f8fafc)',
          'aria-label': '差异导航与筛选',
        },
          props.diffCount >= 1
            ? h('span', { className: 'sw-rl-jump', key: 'jmp' },
              h('button', {
                type: 'button',
                className: 'sw-mini',
                title: '定位到上一处差异',
                onClick: () => props.onJump(-1),
              }, '↑ 上一处'),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                title: '定位到下一处差异',
                onClick: () => props.onJump(1),
              }, '↓ 下一处'),
              h('span', { className: 'sw-rl-jump-pos' },
                '第 ' + String(props.activeDiffIdx >= 0 ? props.activeDiffIdx + 1 : 0) + '/' + String(props.diffCount) + ' 处',
              ),
            )
            : null,
          props.canToggleShowSame
            ? h('button', {
              type: 'button',
              className: 'sw-mini',
              key: 'same',
              onClick: props.onToggleShowSame,
            }, props.showSame ? '只看变化段落' : '显示完整原文')
            : null,
          props.summary !== ''
            ? h('span', { className: 'sw-rl-stats', key: 'st' }, props.summary)
            : null,
          props.approximate === true
            ? h('span', { className: 'sw-warn sw-rl-apx', key: 'apx' }, '文档过长，已退化为整段对照')
            : null,
        ),
      )
      : null,
  )
}
