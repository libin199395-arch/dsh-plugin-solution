/**
 * 演示文稿编辑器基础辅助类型与右侧属性检查器渲染模块（零 Hook，从 ppt-editor.ts 拆出）。
 */
import { createElement as h } from 'react'
import { buildTocEntries, interpolatePptVars, isVisualPptLayout, type PptDeck, type PptLayoutId, type PptSlide, type PptSlideItem, type PptSlideKind } from '../pptschema.js'
import type { PptListDragState, PptPointerDownLike } from './ppt-reorder.js'

export function resolvePptTemplateText(
  raw: string | undefined,
  vars: Readonly<Record<string, string>>,
): string {
  return interpolatePptVars(raw ?? '', vars, { keepUnresolved: false }).trim()
}

export interface PptChapterCandidate {
  id: string
  title: string
  parentTitle: string
  groupId?: string
  groupTitle?: string
  headingNum?: string
  hasContent?: boolean
  imageCount?: number
}

export interface PptProjectImage {
  rel: string
  name: string
  ext: string
  unitId?: string
}

export type PptPlanDensity = 'auto' | 'compact' | 'detailed'

export interface PptPlannedDraftItem {
  key: string
  selected: boolean
  kind: 'section' | 'content'
  sectionTitle: string
  title: string
  subtitle?: string
  aiPrompt: string
  recommendedLayout: PptLayoutId
  sourceUnitIds: string[]
  image?: { rel: string; caption?: string }
}

export interface PptEditorDeliverableRef {
  id: string
  title: string
  kind?: 'doc' | 'ppt'
}

export interface PptEditorProps {
  dir?: string
  deliverableId: string
  deliverables?: readonly PptEditorDeliverableRef[]
  onSelectDeliverable?: (id: string) => void
  onOpenCreate?: () => void
  onDeleteDeliverable?: (id: string) => Promise<void> | void
  onBackToList?: () => void
  onOpenFiles?: (highlightRel?: string) => void
  onClose?: () => void
  toast: (s: string) => void
  onUpdated?: () => void
  /** 为 true 时不使用 createPortal 铺满全屏，直接嵌入父工作台右侧并隐藏重复外壳按钮 */
  embedded?: boolean
  /** 为 true 时对接全局 PPT 模板库接口（/deliverable-templates/*），隐藏项目专属章节与 AI 按钮 */
  templateMode?: boolean
  /** 项目模式下「存入模板库」成功后的回调 */
  onSavedToTemplateLib?: () => void
  /** 嵌入态向父工作台同步脏状态、保存/导出/批量生成忙碌态与未生成页数（供外层最顶栏统一展示状态胶囊、AI 一键生成与保存按钮） */
  onStateChange?: (st: {
    dirty: boolean
    saving: boolean
    exporting: boolean
    ungeneratedCount: number
    generatingAll: boolean
  }) => void
  /** 嵌入态供父工作台最顶栏「保存」按钮与 Ctrl+S 调用的保存触发器 */
  saveTriggerRef?: { current: (() => Promise<boolean>) | null }
  /** 嵌入态供父工作台最顶栏「✨ AI 一键生成」按钮调用的一键生成未生成页触发器 */
  generateAllTriggerRef?: { current: (() => Promise<void>) | null }
  /** 嵌入态子工具栏「导出」按钮紧左侧插槽（例如项目配套材料复用「历史成稿 (N)」入口，与 Word 对齐） */
  subbarRightExtra?: unknown
}

export const PPT_ZOOM_MIN = 0.6
export const PPT_ZOOM_MAX = 1.6
export const PPT_ZOOM_STEP = 0.1
const PPT_NOTES_HEIGHT_KEY = 'sw-ppt-notes-h'
export const PPT_NOTES_AUTO_MIN_H = 92
export const PPT_NOTES_AUTO_MAX_H = 280
export const PPT_NOTES_MANUAL_MIN_H = 84

export function readStoredNotesHeight(): number | null {
  try {
    if (typeof window === 'undefined' || window.localStorage == null) return null
    const raw = window.localStorage.getItem(PPT_NOTES_HEIGHT_KEY)
    if (raw == null || raw.trim() === '') return null
    const n = Number(raw)
    if (!Number.isFinite(n) || n < PPT_NOTES_MANUAL_MIN_H) return null
    return Math.round(n)
  } catch {
    return null
  }
}

export function saveStoredNotesHeight(hPx: number | null): void {
  try {
    if (typeof window === 'undefined' || window.localStorage == null) return
    if (hPx == null) window.localStorage.removeItem(PPT_NOTES_HEIGHT_KEY)
    else window.localStorage.setItem(PPT_NOTES_HEIGHT_KEY, String(Math.round(hPx)))
  } catch { /* ignore */ }
}

export const KIND_LABELS: Record<PptSlideKind, string> = {
  cover: '封面',
  toc: '目录',
  section: '过渡',
  content: '内容',
  ending: '结束',
}

export function nextSlideId(slides: readonly PptSlide[]): string {
  const used = new Set(slides.map((s) => s.id))
  for (let i = 1; i < 1000; i += 1) {
    const id = 's_' + String(i)
    if (!used.has(id)) return id
  }
  return 's_' + Date.now().toString(36)
}

export function buildPptRightInspectorRenderer(ctx: { activeSlide: PptSlide | null; addSlideItem: () => void; addTableRow: () => void; busy: any; chapterMap: any; chapterPickerOpen: boolean; chapterSearch: string; deck: PptDeck | null; doGenerateSingle: (slideId: string) => Promise<void>; filteredChapters: any; generatingSlideId: string; handleUploadLocalImage: (file: File) => Promise<void>; imgFileInputRef: { current: HTMLInputElement | null }; inspectorItemElsRef: { current: Map<number, HTMLDivElement> }; inspectorScrollRef: { current: HTMLDivElement | null }; isMobile: any; isTemplateMode: boolean; listDrag: PptListDragState | null; lockLayout: boolean; props: PptEditorProps; removeSlideItem: (idx: number) => void; removeTableRow: (rowIdx: number) => void; setChapterPickerOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setChapterSearch: (value: (string) | ((prev: string) => string)) => void; setLockLayout: (value: (boolean) | ((prev: boolean) => boolean)) => void; sortedProjectImages: any; startInspectorItemDrag: (kind: 'toc-items' | 'slide-items', index: number, e: PptPointerDownLike) => void; toggleSourceChapter: (unitId: string) => void; updateActiveSlide: (updater: (s: PptSlide) => PptSlide, opts?: { coalesceKey?: string }) => void; updateItemField: (idx: number, patch: Partial<PptSlideItem>) => void; updateTableCell: (rowIdx: number, colIdx: number, val: string) => void; updateTableHeader: (colIdx: number, val: string) => void; uploadingImage: boolean }): any {
  const { activeSlide, addSlideItem, addTableRow, busy, chapterMap, chapterPickerOpen, chapterSearch, deck, doGenerateSingle, filteredChapters, generatingSlideId, handleUploadLocalImage, imgFileInputRef, inspectorItemElsRef, inspectorScrollRef, isMobile, isTemplateMode, listDrag, lockLayout, props, removeSlideItem, removeTableRow, setChapterPickerOpen, setChapterSearch, setLockLayout, sortedProjectImages, startInspectorItemDrag, toggleSourceChapter, updateActiveSlide, updateItemField, updateTableCell, updateTableHeader, uploadingImage } = ctx
  return (): unknown => {
    if (deck == null || activeSlide == null) return null
    const takeawayLen = (activeSlide.takeaway ?? '').length
    const autoTocEntries = activeSlide.kind === 'toc' ? buildTocEntries(deck) : []
    const tocMode: 'auto' | 'custom' = activeSlide.kind === 'toc'
      ? (activeSlide.tocMode === 'auto' || activeSlide.tocMode === 'custom'
        ? activeSlide.tocMode
        : ((activeSlide.items?.length ?? 0) > 0 ? 'custom' : 'auto'))
      : 'auto'
    const buildSeedTocItems = (): PptSlideItem[] => {
      if (autoTocEntries.length > 0) {
        return autoTocEntries.slice(0, 10).map((e) => ({
          title: e.title,
          ...(e.slideCount > 0 ? { detail: `${e.slideCount} 页核心内容` } : {}),
        }))
      }
      return [
        { title: '章节一' },
        { title: '章节二' },
        { title: '章节三' },
        { title: '章节四' },
      ]
    }
    const tocLabelForIndex = (idx1: number): string => {
      const cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
      return idx1 >= 1 && idx1 <= cn.length ? ('章节' + cn[idx1 - 1]) : ('目录项 ' + String(idx1))
    }
    const setCustomTocCount = (targetCount: number): void => {
      const clamped = Math.min(10, Math.max(1, targetCount))
      updateActiveSlide((s) => {
        const cur = [...(s.items ?? [])]
        while (cur.length < clamped) {
          cur.push({ title: tocLabelForIndex(cur.length + 1) })
        }
        return { ...s, tocMode: 'custom', items: cur.slice(0, clamped) }
      })
    }
    const customTocItems = activeSlide.items ?? []
    const hasTopInspectorBlock = (!isTemplateMode && activeSlide.kind === 'content')
      || (activeSlide.kind === 'content' && isVisualPptLayout(activeSlide.layout))
      || activeSlide.kind === 'toc'

    return h('div', {
      ref: inspectorScrollRef,
      className: 'sw-ppt-inspector' + (isMobile ? ' is-mobile' : '') + (listDrag != null && listDrag.kind !== 'slides' ? ' is-dragging-list' : ''),
    },
      // 0. 目录页配置（仅 kind === 'toc' 展示：自动汇总 / 自定义目录双模式）
      activeSlide.kind === 'toc'
        ? h('div', {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '9px',
            padding: '10px',
            borderRadius: '8px',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            minWidth: 0,
            boxSizing: 'border-box',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
            h('span', { style: { fontSize: '12px', fontWeight: 700, color: '#0f172a' } }, '目录配置'),
            h('div', {
              role: 'tablist',
              'aria-label': '目录生成模式',
              style: {
                display: 'inline-flex',
                background: '#e2e8f0',
                padding: '2px',
                borderRadius: '6px',
                gap: '2px',
              },
            },
              h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': tocMode === 'auto',
                onClick: () => updateActiveSlide((s) => ({ ...s, tocMode: 'auto' })),
                style: {
                  border: 'none',
                  borderRadius: '4px',
                  padding: '3px 8px',
                  fontSize: '11px',
                  fontWeight: tocMode === 'auto' ? 700 : 500,
                  cursor: 'pointer',
                  background: tocMode === 'auto' ? '#ffffff' : 'transparent',
                  color: tocMode === 'auto' ? '#0f172a' : '#475569',
                },
              }, '自动汇总'),
              h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': tocMode === 'custom',
                onClick: () => updateActiveSlide((s) => ({
                  ...s,
                  tocMode: 'custom',
                  items: (s.items != null && s.items.length > 0) ? s.items : buildSeedTocItems(),
                })),
                style: {
                  border: 'none',
                  borderRadius: '4px',
                  padding: '3px 8px',
                  fontSize: '11px',
                  fontWeight: tocMode === 'custom' ? 700 : 500,
                  cursor: 'pointer',
                  background: tocMode === 'custom' ? '#ffffff' : 'transparent',
                  color: tocMode === 'custom' ? '#1d4ed8' : '#475569',
                },
              }, '自定义目录'),
            ),
          ),
          tocMode === 'auto'
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } },
              h('div', { style: { fontSize: '11.5px', color: '#475569', lineHeight: 1.45 } },
                `当前自动识别到 ${autoTocEntries.length} 个汇报章节（支持按上限截取前 N 项）。`),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
                h('span', { style: { fontSize: '11px', fontWeight: 600, color: '#64748b' } }, '展示个数'),
                h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px' } },
                  ...([undefined, 3, 4, 5, 6, 8] as const).map((cap) => {
                    const active = activeSlide.tocMaxItems === cap
                    return h('button', {
                      key: cap == null ? 'all' : String(cap),
                      type: 'button',
                      className: 'sw-mini' + (active ? ' on' : ''),
                      onClick: () => updateActiveSlide((s) => {
                        const next = { ...s, tocMode: 'auto' as const }
                        if (cap == null) delete next.tocMaxItems
                        else next.tocMaxItems = cap
                        return next
                      }),
                    }, cap == null ? '全部' : (String(cap) + ' 项'))
                  }),
                ),
              ),
            )
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' } },
                h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                  h('span', { style: { fontSize: '11.5px', fontWeight: 600, color: '#475569' } }, '目录个数'),
                  h('div', { className: 'sw-ppt-fontctl' },
                    h('button', {
                      type: 'button',
                      className: 'sw-ppt-fontctl-btn',
                      title: '减少 1 个目录项',
                      disabled: customTocItems.length <= 1,
                      onClick: () => setCustomTocCount(customTocItems.length - 1),
                    }, '−'),
                    h('span', {
                      style: {
                        minWidth: '34px',
                        textAlign: 'center',
                        fontSize: '11.5px',
                        fontWeight: 600,
                        color: '#0f172a',
                      },
                    }, String(customTocItems.length)),
                    h('button', {
                      type: 'button',
                      className: 'sw-ppt-fontctl-btn',
                      title: '增加 1 个目录项（最多 10 项）',
                      disabled: customTocItems.length >= 10,
                      onClick: () => setCustomTocCount(customTocItems.length + 1),
                    }, '+'),
                  ),
                ),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  title: '从当前幻灯片过渡页与章节自动刷新目录列表',
                  onClick: () => {
                    if (autoTocEntries.length === 0) {
                      props.toast('当前尚未识别到章节，已保留自定义目录')
                      return
                    }
                    updateActiveSlide((s) => ({ ...s, tocMode: 'custom', items: buildSeedTocItems() }))
                    props.toast(`已同步当前 ${Math.min(10, autoTocEntries.length)} 个章节到目录`)
                  },
                }, '同步当前章节'),
              ),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
                ...customTocItems.map((it, idx) => {
                  const isDragging = listDrag?.kind === 'toc-items' && listDrag.fromIndex === idx
                  const dropCls = listDrag?.kind === 'toc-items' && listDrag.effective && listDrag.targetIndex === idx
                    ? (listDrag.position === 'before' ? ' is-drop-before' : ' is-drop-after')
                    : ''
                  return h('div', {
                    key: 'toc-item-' + String(idx),
                    className: 'sw-ppt-item-card is-toc' + (isDragging ? ' is-dragging' : '') + dropCls,
                    ref: (el: HTMLDivElement | null) => {
                      if (el != null) inspectorItemElsRef.current.set(idx, el)
                      else inspectorItemElsRef.current.delete(idx)
                    },
                  },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 } },
                      h('span', {
                        className: 'sw-ppt-drag-grip' + (customTocItems.length <= 1 ? ' is-disabled' : ''),
                        title: '按住上下拖动调整目录项顺序',
                        'aria-hidden': 'true',
                        onPointerDown: (e: PptPointerDownLike) => startInspectorItemDrag('toc-items', idx, e),
                      }, '⋮⋮'),
                      h('span', {
                        style: {
                          fontSize: '12px',
                          fontWeight: 700,
                          color: '#1d4ed8',
                          background: '#eff6ff',
                          borderRadius: '4px',
                          padding: '1px 5px',
                          flexShrink: 0,
                          fontVariantNumeric: 'tabular-nums',
                        },
                      }, String(idx + 1).padStart(2, '0')),
                      h('input', {
                        className: 'sw-input',
                        style: { flex: 1, minWidth: 0, boxSizing: 'border-box', fontSize: '12px', padding: '3px 6px', fontWeight: 600 },
                        placeholder: '目录标题',
                        value: it.title,
                        onInput: (e: { target: { value: string } }) => updateItemField(idx, { title: e.target.value }),
                      }),
                      h('button', {
                        type: 'button',
                        className: 'sw-ppt-item-del',
                        title: '删除此目录项',
                        'aria-label': '删除此目录项',
                        disabled: customTocItems.length <= 1,
                        onClick: () => removeSlideItem(idx),
                      }, '×'),
                    ),
                    h('input', {
                      className: 'sw-input',
                      style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px', padding: '3px 6px' },
                      placeholder: '可选副说明（如：3 页核心内容，留空不显示）',
                      value: it.detail ?? '',
                      onInput: (e: { target: { value: string } }) => updateItemField(idx, { detail: e.target.value }),
                    }),
                  )
                }),
              ),
            ),
        )
        : null,
      // 1. 本页 AI 生成（仅项目内内容页展示；模板库模式隐藏项目专属章节与生成操作）
      !isTemplateMode && activeSlide.kind === 'content'
        ? h('div', {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            padding: '10px',
            borderRadius: '8px',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            minWidth: 0,
            boxSizing: 'border-box',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
            h('span', { style: { fontSize: '12px', fontWeight: 700, color: '#0f172a' } }, '本页 AI 生成'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => setChapterPickerOpen((v) => !v),
            }, chapterPickerOpen ? '收起章节' : ('绑定章节 (' + String((activeSlide.sourceUnitIds ?? []).length) + ')')),
          ),
          (activeSlide.sourceUnitIds ?? []).length > 0
            ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } },
              ...(activeSlide.sourceUnitIds ?? []).map((uid) => {
                const ch = chapterMap.get(uid)
                const label = ch != null ? ((ch.headingNum ? ch.headingNum + ' ' : '') + ch.title) : uid
                return h('span', {
                  key: uid,
                  style: {
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '11px',
                    padding: '2px 7px',
                    borderRadius: '999px',
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    color: '#1e3a8a',
                  },
                },
                  h('span', { style: { maxWidth: '170px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label),
                  h('button', {
                    type: 'button',
                    onClick: () => toggleSourceChapter(uid),
                    style: { border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b', padding: 0, fontSize: '12px', lineHeight: 1 },
                    title: '移除绑定',
                  }, '×'),
                )
              }),
            )
            : h('div', { className: 'sw-dim', style: { fontSize: '11.5px' } }, '未绑定来源章节（生成时仅参考项目表单与本页要求）'),
          chapterPickerOpen
            ? h('div', {
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                background: '#ffffff',
                border: '1px solid #cbd5e1',
                borderRadius: '6px',
                padding: '6px',
                minWidth: 0,
              },
            },
              h('input', {
                className: 'sw-input',
                style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px', padding: '4px 8px' },
                placeholder: '搜索方案章节…',
                value: chapterSearch,
                onInput: (e: { target: { value: string } }) => setChapterSearch(e.target.value),
              }),
              h('div', { style: { maxHeight: '140px', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: '3px' } },
                filteredChapters.length === 0
                  ? h('div', { className: 'sw-dim', style: { fontSize: '11.5px', padding: '4px' } }, '无匹配章节')
                  : filteredChapters.map((c) => {
                    const checked = (activeSlide.sourceUnitIds ?? []).includes(c.id)
                    return h('label', {
                      key: c.id,
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        fontSize: '11.5px',
                        padding: '3px 4px',
                        borderRadius: '4px',
                        cursor: 'pointer',
                        background: checked ? '#eff6ff' : 'transparent',
                      },
                    },
                      h('input', {
                        type: 'checkbox',
                        checked,
                        onChange: () => toggleSourceChapter(c.id),
                      }),
                      h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#0f172a' } },
                        (c.headingNum ? c.headingNum + ' ' : '') + c.title),
                      c.hasContent
                        ? h('span', { style: { fontSize: '10px', color: '#059669', flexShrink: 0 } }, '有稿')
                        : h('span', { style: { fontSize: '10px', color: '#94a3b8', flexShrink: 0 } }, '空'),
                    )
                  }),
              ),
            )
            : null,
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 } },
            h('label', { style: { fontSize: '11.5px', fontWeight: 600, color: '#475569' } }, '本页汇报要求'),
            h('textarea', {
              className: 'sw-input',
              rows: 3,
              style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px', resize: 'vertical', lineHeight: 1.45 },
              placeholder: '例如：提炼 3 个核心建设目标与量化成效指标，语气适合评审专家快速审阅',
              value: activeSlide.aiPrompt ?? '',
              onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, aiPrompt: e.target.value }), { coalesceKey: 'text:' + activeSlide.id }),
            }),
          ),
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
            h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', color: '#475569', cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: lockLayout,
                onChange: (e: { target: { checked: boolean } }) => setLockLayout(e.target.checked),
              }),
              '锁定当前图示',
            ),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: busy,
              onClick: () => { void doGenerateSingle(activeSlide.id) },
            }, generatingSlideId === activeSlide.id ? '生成中…' : '✨ AI 生成本页'),
          ),
        )
        : null,

      // 2. 配图与图注（仅图文版式展示）
      activeSlide.kind === 'content' && isVisualPptLayout(activeSlide.layout)
        ? h('div', {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '7px',
            padding: '9px',
            borderRadius: '8px',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            minWidth: 0,
            boxSizing: 'border-box',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
            h('span', { style: { fontSize: '11.5px', fontWeight: 700, color: '#0f172a' } }, '配图与图注'),
            h('div', { style: { display: 'flex', gap: '4px' } },
              h('input', {
                ref: imgFileInputRef,
                type: 'file',
                accept: '.svg,.png,.jpg,.jpeg,image/svg+xml,image/png,image/jpeg',
                style: { display: 'none' },
                onChange: (e: { target: { files?: FileList | null } }) => {
                  const f = e.target.files?.[0]
                  if (f != null) void handleUploadLocalImage(f)
                },
              }),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: uploadingImage,
                onClick: () => imgFileInputRef.current?.click(),
              }, uploadingImage ? '上传中…' : '上传图片/SVG'),
              activeSlide.image?.rel
                ? h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  onClick: () => updateActiveSlide((s) => {
                    const next = { ...s }
                    delete next.image
                    return next
                  }),
                }, '清除')
                : null,
            ),
          ),
          activeSlide.image?.rel
            ? h('div', {
              style: {
                fontSize: '11px',
                color: '#1e3a8a',
                background: '#eff6ff',
                border: '1px solid #bfdbfe',
                borderRadius: '5px',
                padding: '4px 7px',
                wordBreak: 'break-all',
              },
            }, '已选图件：' + activeSlide.image.rel)
            : h('div', { className: 'sw-dim', style: { fontSize: '11px' } }, '尚未选择图件，可从下方项目图件快选或上传本地图片/SVG'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
            h('span', { style: { fontSize: '11px', fontWeight: 600, color: '#475569' } },
              '选择项目图件（' + String(sortedProjectImages.length) + '）'),
            sortedProjectImages.length === 0
              ? h('div', { className: 'sw-dim', style: { fontSize: '11px' } }, '暂未扫描到项目图件，可点击上方「上传图片/SVG」')
              : h('div', { style: { maxHeight: '124px', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: '3px' } },
                ...sortedProjectImages.map((img) => {
                  const picked = activeSlide.image?.rel === img.rel
                  const isBoundChapter = img.unitId != null && (activeSlide.sourceUnitIds ?? []).includes(img.unitId)
                  return h('button', {
                    key: img.rel,
                    type: 'button',
                    title: img.rel,
                    onClick: () => updateActiveSlide((s) => ({
                      ...s,
                      image: {
                        rel: img.rel,
                        caption: s.image?.caption || img.name.replace(/\.[^.]+$/, ''),
                      },
                    })),
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '4px 6px',
                      borderRadius: '5px',
                      border: picked ? '1.5px solid #2563eb' : '1px solid #e2e8f0',
                      background: picked ? '#eff6ff' : '#ffffff',
                      cursor: 'pointer',
                      textAlign: 'left',
                      fontSize: '11px',
                      color: '#0f172a',
                    },
                  },
                    h('span', {
                      style: {
                        fontSize: '9.5px',
                        fontWeight: 700,
                        padding: '1px 4px',
                        borderRadius: '3px',
                        background: img.ext === 'svg' ? '#ecfdf5' : '#f1f5f9',
                        color: img.ext === 'svg' ? '#047857' : '#475569',
                        textTransform: 'uppercase',
                        flexShrink: 0,
                      },
                    }, img.ext || 'IMG'),
                    h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, img.name),
                    isBoundChapter
                      ? h('span', {
                        style: {
                          fontSize: '9.5px',
                          padding: '1px 5px',
                          borderRadius: '999px',
                          background: '#fef3c7',
                          color: '#92400e',
                          flexShrink: 0,
                        },
                      }, '本页章节')
                      : null,
                  )
                }),
              ),
          ),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
            h('label', { style: { fontSize: '11px', color: '#475569' } }, '图注（可选）'),
            h('input', {
              className: 'sw-input',
              style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11.5px', padding: '4px 7px' },
              placeholder: '例如：图 1 总体网络拓扑与安全分区示意',
              value: activeSlide.image?.caption ?? '',
              onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({
                ...s,
                image: {
                  rel: s.image?.rel ?? '',
                  caption: e.target.value,
                },
              }), { coalesceKey: 'text:' + activeSlide.id }),
            }),
          ),
        )
        : null,

      // 3. 页面内容微调
      h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          borderTop: hasTopInspectorBlock ? '1px solid #e2e8f0' : undefined,
          paddingTop: hasTopInspectorBlock ? '10px' : '0',
          minWidth: 0,
        },
      },
        h('div', { style: { fontSize: '12px', fontWeight: 700, color: '#334155' } }, '页面内容微调'),
        activeSlide.kind === 'content'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
            h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '所属汇报章节'),
            h('input', {
              className: 'sw-input',
              style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px' },
              value: activeSlide.sectionTitle ?? '',
              onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, sectionTitle: e.target.value }), { coalesceKey: 'text:' + activeSlide.id }),
            }),
          )
          : null,
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
          h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '页面标题'),
          h('input', {
            className: 'sw-input',
            style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px' },
            value: activeSlide.title,
            onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, title: e.target.value }), { coalesceKey: 'text:' + activeSlide.id }),
          }),
        ),
        activeSlide.kind !== 'content'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
              h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '副标题'),
              h('input', {
                className: 'sw-input',
                style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px' },
                value: activeSlide.subtitle ?? '',
                onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, subtitle: e.target.value }), { coalesceKey: 'text:' + activeSlide.id }),
              }),
            ),
            activeSlide.kind === 'cover' || activeSlide.kind === 'ending'
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
                h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '落款 / 元信息行'),
                h('input', {
                  className: 'sw-input',
                  style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px' },
                  value: activeSlide.metaLine ?? '',
                  onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, metaLine: e.target.value }), { coalesceKey: 'text:' + activeSlide.id }),
                }),
                h('div', { className: 'sw-dim', style: { fontSize: '11px' } }, '支持 {{项目名称}} / {{建设单位}} / {{编制日期}} 本地自动替换'),
              )
              : null,
          )
          : null,
        activeSlide.kind === 'content'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '11.5px', color: '#475569' } },
              h('label', null, '一句话主结论（建议 <= 30 字）'),
              h('span', { style: { color: takeawayLen > 30 ? '#d97706' : '#64748b' } }, String(takeawayLen) + '/30'),
            ),
            h('input', {
              className: 'sw-input',
              style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px' },
              value: activeSlide.takeaway ?? '',
              onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, takeaway: e.target.value }), { coalesceKey: 'text:' + activeSlide.id }),
            }),
          )
          : null,

        // 内容页要点或表格细粒度编辑器
        activeSlide.kind === 'content' && activeSlide.layout === 'table'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
              h('span', { style: { fontSize: '11.5px', fontWeight: 600, color: '#475569' } }, '精简表格数据'),
              h('button', { type: 'button', className: 'sw-mini', onClick: addTableRow }, '+ 加一行'),
            ),
            activeSlide.table != null
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
                h('div', { style: { display: 'grid', gridTemplateColumns: `repeat(${activeSlide.table.headers.length}, minmax(0, 1fr))`, gap: '4px', minWidth: 0 } },
                  ...activeSlide.table.headers.map((hd, ci) => h('input', {
                    key: 'h-' + String(ci),
                    className: 'sw-input',
                    style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11px', padding: '4px 6px', fontWeight: 600, background: '#f8fafc' },
                    value: hd,
                    onInput: (e: { target: { value: string } }) => updateTableHeader(ci, e.target.value),
                  })),
                ),
                ...activeSlide.table.rows.map((row, ri) => h('div', {
                  key: 'r-' + String(ri),
                  style: { display: 'flex', gap: '4px', alignItems: 'center', minWidth: 0 },
                },
                  h('div', { style: { flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: `repeat(${activeSlide.table!.headers.length}, minmax(0, 1fr))`, gap: '4px' } },
                    ...activeSlide.table!.headers.map((_, ci) => h('input', {
                      key: 'c-' + String(ci),
                      className: 'sw-input',
                      style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11px', padding: '4px 6px' },
                      value: row[ci] ?? '',
                      onInput: (e: { target: { value: string } }) => updateTableCell(ri, ci, e.target.value),
                    })),
                  ),
                  h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    title: '删除此行',
                    style: { flexShrink: 0 },
                    onClick: () => removeTableRow(ri),
                  }, '×'),
                )),
              )
              : null,
          )
          : activeSlide.kind === 'content'
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
                h('span', { style: { fontSize: '11.5px', fontWeight: 600, color: '#475569' } },
                  '图示要点（' + String((activeSlide.items ?? []).length) + '）'),
                h('button', { type: 'button', className: 'sw-mini', onClick: addSlideItem }, '+ 加一项'),
              ),
              ...(activeSlide.items ?? []).map((it, idx) => {
                const itemsLen = (activeSlide.items ?? []).length
                const isDragging = listDrag?.kind === 'slide-items' && listDrag.fromIndex === idx
                const dropCls = listDrag?.kind === 'slide-items' && listDrag.effective && listDrag.targetIndex === idx
                  ? (listDrag.position === 'before' ? ' is-drop-before' : ' is-drop-after')
                  : ''
                return h('div', {
                  key: String(idx),
                  className: 'sw-ppt-item-card' + (isDragging ? ' is-dragging' : '') + dropCls,
                  ref: (el: HTMLDivElement | null) => {
                    if (el != null) inspectorItemElsRef.current.set(idx, el)
                    else inspectorItemElsRef.current.delete(idx)
                  },
                },
                  h('div', { style: { display: 'flex', gap: '4px', alignItems: 'center', minWidth: 0 } },
                    h('span', {
                      className: 'sw-ppt-drag-grip' + (itemsLen <= 1 ? ' is-disabled' : ''),
                      title: '按住上下拖动调整要点顺序',
                      'aria-hidden': 'true',
                      onPointerDown: (e: PptPointerDownLike) => startInspectorItemDrag('slide-items', idx, e),
                    }, '⋮⋮'),
                    activeSlide.layout === 'kpi' || activeSlide.layout === 'process' || activeSlide.layout === 'timeline' || activeSlide.layout === 'chart-bar'
                      ? h('input', {
                        className: 'sw-input',
                        style: { width: '72px', minWidth: 0, boxSizing: 'border-box', flexShrink: 0, fontSize: '11px', padding: '3px 6px' },
                        placeholder: activeSlide.layout === 'chart-bar' ? '数值/占比' : '数字/阶段',
                        value: it.metric ?? '',
                        onInput: (e: { target: { value: string } }) => updateItemField(idx, { metric: e.target.value }),
                      })
                      : activeSlide.layout === 'layers' || activeSlide.layout === 'matrix' || activeSlide.layout === 'pillars' || activeSlide.layout === 'hub-spoke'
                        ? h('input', {
                          className: 'sw-input',
                          style: { width: '72px', minWidth: 0, boxSizing: 'border-box', flexShrink: 0, fontSize: '11px', padding: '3px 6px' },
                          placeholder: activeSlide.layout === 'pillars' ? 'top/pillar/base' : (activeSlide.layout === 'hub-spoke' ? 'hub/节点' : '层/象限'),
                          value: it.tag ?? '',
                          onInput: (e: { target: { value: string } }) => updateItemField(idx, { tag: e.target.value }),
                        })
                        : null,
                    h('input', {
                      className: 'sw-input',
                      style: { flex: 1, minWidth: 0, boxSizing: 'border-box', fontSize: '11.5px', padding: '3px 6px', fontWeight: 600 },
                      placeholder: '要点标题',
                      value: it.title,
                      onInput: (e: { target: { value: string } }) => updateItemField(idx, { title: e.target.value }),
                    }),
                    h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      title: '删除此项',
                      style: { flexShrink: 0 },
                      onClick: () => removeSlideItem(idx),
                    }, '×'),
                  ),
                  h('input', {
                    className: 'sw-input',
                    style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11.5px', padding: '3px 6px' },
                    placeholder: '精简说明（可选）',
                    value: it.detail ?? '',
                    onInput: (e: { target: { value: string } }) => updateItemField(idx, { detail: e.target.value }),
                  }),
                  activeSlide.layout === 'compare' || activeSlide.layout === 'layers' || activeSlide.layout === 'pillars' || (it.bullets != null && it.bullets.length > 0)
                    ? h('textarea', {
                      className: 'sw-input',
                      rows: 2,
                      style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11px', padding: '4px 6px', resize: 'vertical' },
                      placeholder: '子要点（每行一条）',
                      value: (it.bullets ?? []).join('\n'),
                      onInput: (e: { target: { value: string } }) => {
                        const lines = e.target.value.split('\n').map((x) => x.trim()).filter((x) => x !== '')
                        updateItemField(idx, { bullets: lines })
                      },
                    })
                    : null,
                )
              }),
            )
            : null,
      ),
    )
  }
}
