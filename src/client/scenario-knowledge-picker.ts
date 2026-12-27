/**
 * 场景与章级知识库多选器子模块（从 scenario-editor.ts 抽离，严格控制单文件 < 2,500 行）：
 *  1. KnowledgeMultiPickerSheet：紧凑的知识库多选弹窗（支持关键词/拼音搜索 + 标签快筛 + 勾选）；
 *  2. ScenarioBaselineKnowledgeControl：场景顶栏「场景通用知识」一键管理入口（紧邻默认合稿格式）；
 *  3. ScenarioSlotKnowledgeCard：场景右侧章/节详情面板的「本章/本节关联知识库」区块（含祖先章自动继承提示）。
 */
import { createElement as h, useEffect, useMemo, useState } from 'react'
import type { KnowledgeItemMeta } from '../api.js'
import { API, apiGet } from './http.js'
import {
  compareKnowledgeItemsByPinyin,
  matchesKnowledgeSearchTerms,
  splitKnowledgeSearchTerms,
} from './knowledge-logic.js'
import { compareTextByPinyin } from './node-manager-dialogs.js'
import { InfoHelpButton, Sheet } from './ui-shared.js'

/** 紧凑型全局知识库多选弹窗（关键词/拼音搜索 + 标签快筛 + 勾选） */
export function KnowledgeMultiPickerSheet(props: {
  title: string
  sub?: string
  selectedIds: string[]
  items?: KnowledgeItemMeta[]
  confirmText?: string
  busy?: boolean
  onConfirm: (nextIds: string[]) => void | Promise<void>
  onClose: () => void
}): unknown {
  const [loadedItems, setLoadedItems] = useState<KnowledgeItemMeta[]>(props.items ?? [])
  const [loading, setLoading] = useState(props.items == null)
  const [draftIds, setDraftIds] = useState<string[]>(() => [...new Set(props.selectedIds)])
  const [q, setQ] = useState('')
  const [tagFilter, setTagFilter] = useState('')

  useEffect(() => {
    if (props.items != null) {
      setLoadedItems(props.items)
      setLoading(false)
      return
    }
    let alive = true
    setLoading(true)
    void apiGet<{ ok?: boolean; items?: KnowledgeItemMeta[] }>(API + '/knowledge/list')
      .then((j) => {
        if (!alive) return
        if (j.ok === true && Array.isArray(j.items)) setLoadedItems(j.items)
      })
      .catch(() => {})
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [props.items])

  const allTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const it of loadedItems) {
      for (const tg of it.tags ?? []) counts.set(tg, (counts.get(tg) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => compareTextByPinyin(a[0], b[0]))
  }, [loadedItems])

  const terms = useMemo(() => splitKnowledgeSearchTerms(q), [q])
  const filtered = useMemo(() => {
    return loadedItems
      .filter((it) => {
        if (tagFilter !== '' && !(it.tags ?? []).includes(tagFilter)) return false
        return matchesKnowledgeSearchTerms(it, terms)
      })
      .sort(compareKnowledgeItemsByPinyin)
  }, [loadedItems, tagFilter, terms])

  const toggle = (id: string): void => {
    setDraftIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  return h(Sheet, {
    title: props.title,
    wrapClassName: 'sw-asm-over',
    onClose: () => { if (props.busy !== true) props.onClose() },
    headAction: h(InfoHelpButton, {
      title: props.title + '说明',
      align: 'right',
      items: [props.sub ?? '勾选后保存生效，零文件拷贝'],
    }),
    footer: h('div', { className: 'sw-sheet-f' },
      h('span', { className: 'sw-hint' }, `已选 ${String(draftIds.length)} 条知识资料`),
      draftIds.length > 0
        ? h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: props.busy === true,
          onClick: () => setDraftIds([]),
        }, '清空已选')
        : null,
      h('span', { className: 'sw-grow' }),
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: props.busy === true,
        onClick: props.onClose,
      }, '取消'),
      h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: props.busy === true,
        onClick: () => { void props.onConfirm(draftIds) },
      }, props.busy === true ? '保存中…' : (props.confirmText ?? '确认')),
    ),
  },
    h('div', { style: { padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '66vh', overflow: 'auto' } },
      h('input', {
        className: 'sw-input',
        value: q,
        placeholder: '搜索知识标题 / 标签 / 拼音首字母…',
        'aria-label': '搜索知识库资料',
        onChange: (e: { target: { value: string } }) => setQ(e.target.value),
      }),
      allTags.length > 0
        ? h('div', { className: 'sw-kb-sec-pills', role: 'tablist', 'aria-label': '按标签快筛' },
          h('button', {
            key: '__all__',
            type: 'button',
            className: 'sw-kb-sec-pill' + (tagFilter === '' ? ' on' : ''),
            onClick: () => setTagFilter(''),
          }, `全部 (${String(loadedItems.length)})`),
          ...allTags.map(([tg, cnt]) => h('button', {
            key: 'ftg-' + tg,
            type: 'button',
            className: 'sw-kb-sec-pill' + (tagFilter === tg ? ' on' : ''),
            onClick: () => setTagFilter(tagFilter === tg ? '' : tg),
          }, `${tg} (${String(cnt)})`)),
        )
        : null,
      loading
        ? h('div', { className: 'sw-dim', style: { padding: '18px', textAlign: 'center' } }, '正在读取知识库…')
        : filtered.length === 0
          ? h('div', { className: 'sw-dim', style: { padding: '18px', textAlign: 'center' } },
            loadedItems.length === 0
              ? '全局知识库暂无资料，请先前往「知识库」导入或新建资料。'
              : '没有匹配的知识资料')
          : filtered.map((it) => {
            const on = draftIds.includes(it.id)
            return h('div', {
              key: 'kmp-' + it.id,
              className: 'sw-kb-pickcard' + (on ? ' on' : ''),
              onClick: () => toggle(it.id),
            },
              h('div', { className: 'sw-kb-pickcard-h' },
                h('input', { type: 'checkbox', checked: on, onChange: () => {} }),
                h('span', { style: { flex: 1 } }, it.title),
                h('span', { className: 'sw-dim' }, `${String(it.chars)} 字`),
              ),
              it.summary ? h('div', { className: 'sw-kb-pickcard-sum' }, it.summary) : null,
              (it.tags?.length ?? 0) > 0
                ? h('div', { className: 'sw-kb-pickcard-meta' },
                  ...(it.tags ?? []).map((tg) => h('span', { key: tg, className: 'sw-nlm-tag', title: tg },
                    h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                      h('span', { className: 'sw-mq-inner' }, tg),
                    ),
                  )))
                : null,
            )
          }),
    ),
  )
}

/** 场景顶栏「场景通用知识」紧凑入口（紧邻默认合稿格式） */
export function ScenarioBaselineKnowledgeControl(props: {
  baselineIds: string[]
  kbMap: Map<string, KnowledgeItemMeta>
  disabled?: boolean
  onOpen: () => void
}): unknown {
  const count = props.baselineIds.length
  const titles = props.baselineIds.map((id) => props.kbMap.get(id)?.title ?? id)
  return h('button', {
    type: 'button',
    className: 'sw-mini sw-scn-kb-topbtn' + (count > 0 ? ' on' : ''),
    disabled: props.disabled === true,
    title: count > 0
      ? '场景通用知识（新建项目自动设为全项目基准参考）：' + titles.join('、')
      : '配置场景通用知识：使用本场景新建项目时自动设为项目基准知识',
    onClick: props.onOpen,
  },
    '通用知识',
    count > 0 ? h('span', { className: 'sw-scn-kb-topcnt' }, String(count)) : null,
  )
}

/** 场景右侧章/节详情卡片：配置本章（向下自动继承）或本节关联知识库 */
export function ScenarioSlotKnowledgeCard(props: {
  slotType: 'module' | 'task'
  slotId: string
  boundIds: string[]
  inheritedFromAncestors?: Array<{ kbId: string; chapterId: string; chapterTitle: string }>
  kbMap: Map<string, KnowledgeItemMeta>
  disabled?: boolean
  onPick: () => void
  onRemove: (kbId: string) => void
}): unknown {
  const isMod = props.slotType === 'module'
  const inherited = (props.inheritedFromAncestors ?? []).filter((x) => !props.boundIds.includes(x.kbId))
  return h('div', { className: 'sw-block' },
    h('div', { className: 'sw-block-h' },
      h('span', null, isMod ? '本章关联知识库（章下全部小节自动继承）' : '本节关联知识库'),
      props.boundIds.length > 0
        ? h('span', { className: 'sw-nlm-cntpill' }, `已绑 ${String(props.boundIds.length)} 条`)
        : null,
      h('span', { className: 'sw-grow' }),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: props.disabled === true,
        onClick: props.onPick,
      }, props.boundIds.length > 0 ? '管理关联知识' : '+ 绑定知识库'),
    ),
    h('div', { className: 'sw-block-b sw-scn-kb-body' },
      props.boundIds.length === 0
        ? h('div', { className: 'sw-dim', style: { fontSize: '12.5px' } },
          isMod
            ? '暂未绑定本章知识库；绑定后，新建项目自动继承，且本章下所有子章与小节在派工时都会自动获得这些只读参考知识。'
            : '暂未为本节单独绑定知识库；若整章共用某份知识，推荐直接绑在所属章上自动穿透生效。')
        : h('div', { className: 'sw-scn-kb-chips' },
          ...props.boundIds.map((id) => {
            const meta = props.kbMap.get(id)
            const label = meta?.title ?? id
            return h('span', {
              key: 'skb-' + id,
              className: 'sw-scn-kb-chip' + (meta == null ? ' is-missing' : ''),
              title: meta != null
                ? `${meta.title}（${String(meta.chars)} 字）`
                : `知识条目 ${id}（当前全局知识库未找到）`,
            },
              h('span', { className: 'sw-scn-kb-chip-t' }, label),
              h('button', {
                type: 'button',
                className: 'sw-scn-kb-chip-x',
                'aria-label': '移除知识 ' + label,
                title: '取消绑定（保存场景后生效）',
                onClick: () => props.onRemove(id),
              }, '×'),
            )
          }),
        ),
      inherited.length > 0
        ? h('div', { className: 'sw-scn-kb-inh' },
          h('span', { className: 'sw-scn-kb-inh-lbl' }, '自动继承自所属章：'),
          ...inherited.map((item) => {
            const meta = props.kbMap.get(item.kbId)
            return h('span', {
              key: 'inh-' + item.chapterId + '-' + item.kbId,
              className: 'sw-kb-inherit-pill',
              title: `来自所属章「${item.chapterTitle}」的知识库绑定，派工时自动穿透生效`,
            }, `${meta?.title ?? item.kbId}（${item.chapterTitle}）`)
          }),
        )
        : null,
    ),
  )
}
