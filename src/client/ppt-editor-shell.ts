/**
 * 演示文稿编辑器主工作区画布、缩略图栏、演讲者备注与主题弹层视图（零 Hook，从 PptEditor 拆出）。
 */
import { createElement as h } from 'react'
import { ConfirmDialog } from './ui-shared.js'
import { clearRecentColors, formatHexWithRgbTitle, parseColorInputToHex, recordRecentColor } from './unified-toolbar.js'
import { PptCanvas } from './ppt-canvas.js'
import { PPT_ASPECT_RATIOS, PPT_ASPECT_SPECS, PPT_FONT_SCALE_MAX, PPT_FONT_SCALE_MIN, PPT_LAYOUTS, type PptContentLogoAlign, type PptCoverStyle, type PptDeck, type PptLayoutId, type PptSlide, type PptSlideKind, type PptThemeId, type PptThemeSpec } from '../pptschema.js'
import { KIND_LABELS, PPT_ZOOM_MAX, PPT_ZOOM_MIN, PPT_ZOOM_STEP, type PptEditorProps, type PptPlanDensity, type PptPlannedDraftItem, resolvePptTemplateText } from './ppt-editor-inspector.js'
import type { PptListDragState, PptPointerDownLike } from './ppt-reorder.js'

export function renderPptShellChildren(ctx: { activeAutoScale: any; activeEffScale: any; activeSlide: PptSlide | null; activeSlideIndex: any; addSlide: (kind: PptSlideKind) => void; allThemes: readonly PptThemeSpec[]; applyCanvasFit: (mode: 'page' | 'width') => void; busy: any; canvasFit: 'page' | 'width' | 'manual'; canvasZoom: number; chapterImgCounts: any; confirmDeleteSlideId: string; contCardElsRef: { current: Map<string, HTMLDivElement> }; contScrollRef: { current: HTMLDivElement | null }; contentLogoInputRef: { current: HTMLInputElement | null }; coverLogoInputRef: { current: HTMLInputElement | null }; curLayoutMeta: any; curTheme: PptThemeSpec; customThemes: PptThemeSpec[]; deck: PptDeck | null; delConfirmOpen: boolean; delThemeTarget: PptThemeSpec | null; deleteSlide: (id: string) => void; deleting: boolean; diagramLayouts: any; doApplyPlanDrafts: (generateAfter: boolean) => Promise<void>; doDeleteCustomTheme: (target: PptThemeSpec) => Promise<void>; doGenerateSingle: (slideId: string) => Promise<void>; doRunPlanChapters: () => Promise<void>; doSaveCustomTheme: () => Promise<void>; embeddedTopbar: any; endingLogoInputRef: { current: HTMLInputElement | null }; err: string; formVars: Record<string, string>; generatingSlideId: string; goToSlideIndex: (nextIdx: number, opts?: { scrollContinuous?: boolean }) => void; handleContinuousScroll: () => void; handlePickThemeLogo: (slot: 'cover' | 'ending' | 'content', file: File | null) => Promise<void>; handleSingleStageWheel: (e: { deltaY: number; deltaX: number; ctrlKey?: boolean; metaKey?: boolean; preventDefault: () => void }) => void; isCurrentStale: any; isEmbedded: boolean; isMobile: any; isTemplateMode: boolean; layoutMenuOpen: boolean; layoutPopRef: { current: HTMLDivElement | null }; listDrag: PptListDragState | null; loading: boolean; mobileTab: 'nav' | 'canvas' | 'edit'; navItemElsRef: { current: Map<string, HTMLDivElement> }; navListRef: { current: HTMLDivElement | null }; notesDragging: boolean; notesHeadRef: { current: HTMLButtonElement | null }; notesOpen: boolean; notesTextareaRef: { current: HTMLTextAreaElement | null }; openPlanModal: () => void; openThemeModal: (editing?: PptThemeSpec) => void; planChapterGroups: any; planDensity: PptPlanDensity; planDrafts: PptPlannedDraftItem[]; planErr: string; planIncludeDivider: boolean; planInsertPos: 'before-ending' | 'after-current'; planLoading: boolean; planMeta: { totalChars: number; imageCount: number } | null; planModalOpen: boolean; planSearch: string; planStep: 1 | 2; planSubmitting: boolean; planUnitIds: string[]; props: PptEditorProps; recentColors: any; renderRightInspector: () => unknown; resetActiveFontScale: () => void; resetNotesAutoHeight: () => void; resolveImageUrl: (rel: string) => string; resolvedNotesH: any; selectSlideById: (slideId: string, opts?: { scrollContinuous?: boolean }) => void; setConfirmDeleteSlideId: (value: (string) | ((prev: string) => string)) => void; setDelConfirmOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setDelThemeTarget: (value: (PptThemeSpec | null) | ((prev: PptThemeSpec | null) => PptThemeSpec | null)) => void; setDeleting: (value: (boolean) | ((prev: boolean) => boolean)) => void; setLayoutMenuOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setMobileTab: (value: ('nav' | 'canvas' | 'edit') | ((prev: 'nav' | 'canvas' | 'edit') => 'nav' | 'canvas' | 'edit')) => void; setNotesOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPlanDensity: (value: (PptPlanDensity) | ((prev: PptPlanDensity) => PptPlanDensity)) => void; setPlanDrafts: (value: (PptPlannedDraftItem[]) | ((prev: PptPlannedDraftItem[]) => PptPlannedDraftItem[])) => void; setPlanErr: (value: (string) | ((prev: string) => string)) => void; setPlanIncludeDivider: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPlanInsertPos: (value: ('before-ending' | 'after-current') | ((prev: 'before-ending' | 'after-current') => 'before-ending' | 'after-current')) => void; setPlanModalOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPlanSearch: (value: (string) | ((prev: string) => string)) => void; setPlanStep: (value: (1 | 2) | ((prev: 1 | 2) => 1 | 2)) => void; setPlanUnitIds: (value: (string[]) | ((prev: string[]) => string[])) => void; setThemeAccent: (value: (string) | ((prev: string) => string)) => void; setThemeClearContentLogo: (value: (boolean) | ((prev: boolean) => boolean)) => void; setThemeClearCoverLogo: (value: (boolean) | ((prev: boolean) => boolean)) => void; setThemeClearEndingLogo: (value: (boolean) | ((prev: boolean) => boolean)) => void; setThemeContentLogoAlign: (value: (PptContentLogoAlign) | ((prev: PptContentLogoAlign) => PptContentLogoAlign)) => void; setThemeContentLogoDataUrl: (value: (string) | ((prev: string) => string)) => void; setThemeContentLogoFileName: (value: (string) | ((prev: string) => string)) => void; setThemeCoverLogoDataUrl: (value: (string) | ((prev: string) => string)) => void; setThemeCoverLogoFileName: (value: (string) | ((prev: string) => string)) => void; setThemeCoverStyle: (value: (PptCoverStyle) | ((prev: PptCoverStyle) => PptCoverStyle)) => void; setThemeEndingLogoDataUrl: (value: (string) | ((prev: string) => string)) => void; setThemeEndingLogoFileName: (value: (string) | ((prev: string) => string)) => void; setThemeEndingSameAsCover: (value: (boolean) | ((prev: boolean) => boolean)) => void; setThemeErr: (value: (string) | ((prev: string) => string)) => void; setThemeModalOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setThemeName: (value: (string) | ((prev: string) => string)) => void; setThemePrimary: (value: (string) | ((prev: string) => string)) => void; setViewMode: (value: ('single' | 'continuous') | ((prev: 'single' | 'continuous') => 'single' | 'continuous')) => void; singleStageRef: { current: HTMLDivElement | null }; slideDisplayW: any; stageColRef: { current: HTMLDivElement | null }; staleSet: any; standaloneTopbar: any; startNotesDrag: (e: {
    button?: number
    clientY: number
    pointerId?: number
    preventDefault: () => void
    currentTarget?: { setPointerCapture?: (id: number) => void; releasePointerCapture?: (id: number) => void } | null
  }) => void; startSlideDrag: (index: number, e: PptPointerDownLike) => void; stepActiveFontScale: (delta: number) => void; stepCanvasZoom: (delta: number) => void; suppressNavClickUntilRef: { current: number }; switchLayout: (nextLayout: PptLayoutId) => void; themeAccent: string; themeAccentDirtyRef: { current: string | null }; themeAccentPickerRef: { current: string }; themeBusy: boolean; themeClearContentLogo: boolean; themeClearCoverLogo: boolean; themeClearEndingLogo: boolean; themeContentLogoAlign: PptContentLogoAlign; themeContentLogoDataUrl: string; themeCoverLogoDataUrl: string; themeCoverStyle: PptCoverStyle; themeEditId: string; themeEndingLogoDataUrl: string; themeEndingSameAsCover: boolean; themeErr: string; themeExistingContentLogoUrl: string; themeExistingCoverLogoUrl: string; themeExistingEndingLogoUrl: string; themeModalOpen: boolean; themeName: string; themePrimary: string; themePrimaryDirtyRef: { current: string | null }; themePrimaryPickerRef: { current: string }; togglePlanGroup: (ids: readonly string[]) => void; togglePlanUnit: (unitId: string) => void; updateActiveSlide: (updater: (s: PptSlide) => PptSlide, opts?: { coalesceKey?: string }) => void; updateDeck: (updater: (cur: PptDeck) => PptDeck, opts?: { coalesceKey?: string; nextActiveSlideId?: string }) => void; viewMode: 'single' | 'continuous'; visualLayouts: any; zoomPct: any }): any {
  const { activeAutoScale, activeEffScale, activeSlide, activeSlideIndex, addSlide, allThemes, applyCanvasFit, busy, canvasFit, canvasZoom, chapterImgCounts, confirmDeleteSlideId, contCardElsRef, contScrollRef, contentLogoInputRef, coverLogoInputRef, curLayoutMeta, curTheme, customThemes, deck, delConfirmOpen, delThemeTarget, deleteSlide, deleting, diagramLayouts, doApplyPlanDrafts, doDeleteCustomTheme, doGenerateSingle, doRunPlanChapters, doSaveCustomTheme, embeddedTopbar, endingLogoInputRef, err, formVars, generatingSlideId, goToSlideIndex, handleContinuousScroll, handlePickThemeLogo, handleSingleStageWheel, isCurrentStale, isEmbedded, isMobile, isTemplateMode, layoutMenuOpen, layoutPopRef, listDrag, loading, mobileTab, navItemElsRef, navListRef, notesDragging, notesHeadRef, notesOpen, notesTextareaRef, openPlanModal, openThemeModal, planChapterGroups, planDensity, planDrafts, planErr, planIncludeDivider, planInsertPos, planLoading, planMeta, planModalOpen, planSearch, planStep, planSubmitting, planUnitIds, props, recentColors, renderRightInspector, resetActiveFontScale, resetNotesAutoHeight, resolveImageUrl, resolvedNotesH, selectSlideById, setConfirmDeleteSlideId, setDelConfirmOpen, setDelThemeTarget, setDeleting, setLayoutMenuOpen, setMobileTab, setNotesOpen, setPlanDensity, setPlanDrafts, setPlanErr, setPlanIncludeDivider, setPlanInsertPos, setPlanModalOpen, setPlanSearch, setPlanStep, setPlanUnitIds, setThemeAccent, setThemeClearContentLogo, setThemeClearCoverLogo, setThemeClearEndingLogo, setThemeContentLogoAlign, setThemeContentLogoDataUrl, setThemeContentLogoFileName, setThemeCoverLogoDataUrl, setThemeCoverLogoFileName, setThemeCoverStyle, setThemeEndingLogoDataUrl, setThemeEndingLogoFileName, setThemeEndingSameAsCover, setThemeErr, setThemeModalOpen, setThemeName, setThemePrimary, setViewMode, singleStageRef, slideDisplayW, stageColRef, staleSet, standaloneTopbar, startNotesDrag, startSlideDrag, stepActiveFontScale, stepCanvasZoom, suppressNavClickUntilRef, switchLayout, themeAccent, themeAccentDirtyRef, themeAccentPickerRef, themeBusy, themeClearContentLogo, themeClearCoverLogo, themeClearEndingLogo, themeContentLogoAlign, themeContentLogoDataUrl, themeCoverLogoDataUrl, themeCoverStyle, themeEditId, themeEndingLogoDataUrl, themeEndingSameAsCover, themeErr, themeExistingContentLogoUrl, themeExistingCoverLogoUrl, themeExistingEndingLogoUrl, themeModalOpen, themeName, themePrimary, themePrimaryDirtyRef, themePrimaryPickerRef, togglePlanGroup, togglePlanUnit, updateActiveSlide, updateDeck, viewMode, visualLayouts, zoomPct } = ctx
  return [
      // 顶栏（嵌入态对齐 Word 极简子工具栏：左侧新建/拆页，右侧历史成稿+导出；独立全屏态保持完整顶栏）
      isEmbedded ? embeddedTopbar : standaloneTopbar,

      err !== ''
        ? h('div', {
          className: 'sw-ferr',
          role: 'alert',
          style: { margin: '8px 14px 0', flexShrink: 0 },
        }, err)
        : null,

      // 手机/窄屏三段视图切换（对齐全局格式管理 .sw-fmt-mobtabs）
      isMobile && !loading && deck != null
        ? h('div', { className: 'sw-ppt-mobtabs', role: 'tablist', 'aria-label': 'PPT 编辑视图切换' },
          ...([
            ['nav', '汇报目录（' + String(deck.slides.length) + '）'],
            ['canvas', '画布预览'],
            ['edit', '页面编辑'],
          ] as const).map(([key, label]) =>
            h('button', {
              key,
              type: 'button',
              role: 'tab',
              'aria-selected': mobileTab === key,
              className: 'sw-ppt-mobtab' + (mobileTab === key ? ' on' : ''),
              onClick: () => setMobileTab(key),
            }, label),
          ),
        )
        : null,

      // 三栏主工作区
      loading || deck == null
        ? h('div', { style: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#64748b', fontSize: '13px' } },
          loading ? '正在读取 PPT 汇报数据…' : '无法读取 PPT 数据')
        : h('div', { style: { flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' } },
          // 左栏：汇报页目录树
          !isMobile || mobileTab === 'nav'
            ? h('div', { className: 'sw-ppt-nav' + (isMobile ? ' is-mobile' : '') },
            h('div', { className: 'sw-ppt-nav-hd' },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' } },
                h('span', { style: { fontSize: '12px', fontWeight: 700, color: '#334155' } },
                  '汇报页目录（' + String(deck.slides.length) + '）'),
              ),
              !isEmbedded
                ? h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } },
                  h('button', { type: 'button', className: 'sw-mini', onClick: () => addSlide('content'), title: '新增内容页' }, '+ 内容页'),
                  h('button', { type: 'button', className: 'sw-mini', onClick: () => addSlide('section'), title: '新增章节过渡页' }, '+ 过渡'),
                  !isTemplateMode
                    ? h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      disabled: busy,
                      onClick: openPlanModal,
                      title: '根据所选章节体量与自带图件，智能规划多页分镜并批量生成',
                    }, '✨ 智能拆页')
                    : null,
                )
                : null,
            ),
            h('div', {
              ref: navListRef,
              className: 'sw-ppt-nav-list' + (listDrag?.kind === 'slides' ? ' is-dragging-list' : ''),
            },
              ...deck.slides.map((s, idx) => {
                const selected = activeSlide?.id === s.id
                const stale = staleSet.has(s.id)
                const isGen = (s.generatedAt ?? '').trim() !== ''
                const isRunning = generatingSlideId === s.id
                const displayTitle = resolvePptTemplateText(s.title, formVars) || s.title
                const pageNumStr = String(idx + 1).padStart(2, '0')
                const layoutLabel = s.kind === 'content'
                  ? (PPT_LAYOUTS.find((l) => l.id === s.layout)?.label ?? '卡片')
                  : ''
                const metaText = isRunning ? '生成中…' : layoutLabel
                const fullTip = `${pageNumStr} · ${s.kind === 'content' ? layoutLabel : KIND_LABELS[s.kind]} · ${displayTitle}`
                const canDelete = deck.slides.length > 1
                const isDragging = listDrag?.kind === 'slides' && listDrag.fromIndex === idx
                const isConfirmDel = confirmDeleteSlideId === s.id
                const dropCls = listDrag?.kind === 'slides' && listDrag.effective && listDrag.targetIndex === idx
                  ? (listDrag.position === 'before' ? ' is-drop-before' : ' is-drop-after')
                  : ''
                return h('div', {
                  key: s.id,
                  title: fullTip,
                  className: 'sw-ppt-nav-item'
                    + (selected ? ' on' : '')
                    + (canDelete ? ' has-del' : '')
                    + (isConfirmDel ? ' is-confirm-del' : '')
                    + (isDragging ? ' is-dragging' : '')
                    + dropCls,
                  ref: (el: HTMLDivElement | null) => {
                    if (el != null) navItemElsRef.current.set(s.id, el)
                    else navItemElsRef.current.delete(s.id)
                  },
                  onPointerDown: (e: PptPointerDownLike) => startSlideDrag(idx, e),
                  onClick: () => {
                    if (Date.now() < suppressNavClickUntilRef.current) return
                    selectSlideById(s.id)
                    if (isMobile) setMobileTab('canvas')
                  },
                },
                  h('span', {
                    className: 'sw-ppt-drag-grip' + (deck.slides.length <= 1 ? ' is-disabled' : ''),
                    title: '按住上下拖动调整页面顺序',
                    'aria-hidden': 'true',
                  }, '⋮⋮'),
                  h('span', { className: 'sw-ppt-nav-idx' }, pageNumStr),
                  s.kind !== 'content'
                    ? h('span', { className: 'sw-ppt-nav-kind is-special' }, KIND_LABELS[s.kind])
                    : null,
                  h('span', {
                    title: fullTip,
                    className: 'sw-ppt-nav-title',
                  }, displayTitle),
                  h('div', {
                    className: 'sw-ppt-nav-tail',
                    onClick: (e: { stopPropagation: () => void }) => e.stopPropagation(),
                  },
                    isConfirmDel
                      ? [
                        h('button', {
                          key: 'del-ok',
                          type: 'button',
                          className: 'sw-ppt-nav-del-ok',
                          title: '确认删除该页（删除后可用 Ctrl+Z 恢复）',
                          onClick: (e: { stopPropagation: () => void }) => {
                            e.stopPropagation()
                            deleteSlide(s.id)
                          },
                        }, '确认删'),
                        h('button', {
                          key: 'del-cancel',
                          type: 'button',
                          className: 'sw-ppt-nav-del-cancel',
                          title: '取消删除',
                          onClick: (e: { stopPropagation: () => void }) => {
                            e.stopPropagation()
                            setConfirmDeleteSlideId('')
                          },
                        }, '取消'),
                      ]
                      : [
                        metaText !== ''
                          ? h('span', { key: 'meta', className: 'sw-ppt-nav-meta' }, metaText)
                          : null,
                        stale
                          ? h('span', {
                            key: 'dot-stale',
                            title: '绑定来源章节正文已更新，建议重新生成本页',
                            className: 'sw-ppt-nav-dot is-stale',
                          })
                          : isGen
                            ? h('span', {
                              key: 'dot-gen',
                              title: '已由 AI 生成',
                              className: 'sw-ppt-nav-dot is-gen',
                            })
                            : null,
                        canDelete
                          ? h('button', {
                            key: 'del-ask',
                            type: 'button',
                            className: 'sw-ppt-nav-del',
                            title: '删除页',
                            'aria-label': '删除页',
                            onClick: (e: { stopPropagation: () => void }) => {
                              e.stopPropagation()
                              setConfirmDeleteSlideId(s.id)
                            },
                          }, '×')
                          : null,
                      ],
                  ),
                )
              }),
            ),
          )
            : null,

          // 中栏：画布上方工具条（一排直点配色主题 + 图示版式/字号 + 画面比例 + 单页/连页 + 页面缩放 + 页码）+ 实时预览画布 + 底部可折叠演讲备注
          !isMobile || mobileTab === 'canvas'
            ? h('div', {
              ref: stageColRef,
            style: {
              flex: 1,
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              background: '#f1f5f9',
              overflow: 'hidden',
            },
          },
            // 画布上方工具条（.sw-ppt-canvasbar）
            activeSlide != null
              ? h('div', { className: 'sw-ppt-canvasbar' },
                // 一排直点配色切换 + 末尾「+」打开自定义主题与 Logo 管理
                h('div', { className: 'sw-ppt-themes', role: 'group', 'aria-label': '汇报配色主题' },
                  ...allThemes.map((t) => {
                    const active = deck.themeId === t.id
                    return h('button', {
                      key: t.id,
                      type: 'button',
                      className: 'sw-ppt-theme-pill' + (active ? ' on' : ''),
                      'aria-pressed': active,
                      title: t.name + (t.desc ? (' · ' + t.desc) : '') + (t.isCustom === true ? '（自定义主题，点末尾 + 可管理编辑）' : ''),
                      onClick: () => updateDeck((cur) => ({ ...cur, themeId: t.id as PptThemeId })),
                    },
                      h('span', { className: 'sw-ppt-theme-dots' },
                        h('span', { className: 'sw-ppt-dot-lg', style: { background: t.coverBg, border: '1px solid rgba(15,23,42,0.18)' } }),
                        h('span', { className: 'sw-ppt-dot-sm', style: { background: t.coverAccent ?? t.accent } }),
                      ),
                      h('span', { className: 'sw-ppt-theme-name' }, t.name),
                    )
                  }),
                  h('button', {
                    type: 'button',
                    className: 'sw-ppt-theme-add',
                    title: '自定义主题与 Logo',
                    'aria-label': '自定义主题与 Logo',
                    onClick: () => openThemeModal(),
                  }, '+'),
                ),
                h('div', { className: 'sw-ppt-canvasbar-row' },
                  h('div', { className: 'sw-ppt-subbar-l' },
                    activeSlide.kind === 'content' && curLayoutMeta != null
                      ? [
                        h('div', { key: 'layout-pop', className: 'sw-ppt-pop-wrap', ref: layoutPopRef },
                          h('button', {
                            type: 'button',
                            className: 'sw-ppt-trigger sw-ppt-trigger-sm' + (layoutMenuOpen ? ' on' : ''),
                            title: '切换本页图示版式（14 种）',
                            onClick: () => setLayoutMenuOpen((v) => !v),
                          },
                            h('span', { className: 'sw-ppt-ctl-lbl', style: { fontWeight: 500 } }, '图示版式'),
                            h('span', { style: { fontWeight: 700 } }, curLayoutMeta.label),
                            h('span', { className: 'sw-ppt-ctl-lbl', style: { fontSize: '10px' } }, '▾'),
                          ),
                          layoutMenuOpen
                            ? h('div', { className: 'sw-ppt-popover sw-ppt-layout-pop', role: 'menu' },
                              h('div', null,
                                h('div', { className: 'sw-ppt-layout-grp-t' }, '矢量图示（11 种）'),
                                h('div', { className: 'sw-ppt-layout-grid4' },
                                  ...diagramLayouts.map((l) => {
                                    const on = (activeSlide.layout ?? 'cards') === l.id
                                    return h('button', {
                                      key: l.id,
                                      type: 'button',
                                      title: l.desc,
                                      className: 'sw-ppt-layout-chip' + (on ? ' on' : ''),
                                      onClick: () => {
                                        switchLayout(l.id)
                                        setLayoutMenuOpen(false)
                                      },
                                    }, l.label)
                                  }),
                                ),
                              ),
                              h('div', null,
                                h('div', { className: 'sw-ppt-layout-grp-t' }, '图文大图（3 种）'),
                                h('div', { className: 'sw-ppt-layout-grid3' },
                                  ...visualLayouts.map((l) => {
                                    const on = (activeSlide.layout ?? 'cards') === l.id
                                    return h('button', {
                                      key: l.id,
                                      type: 'button',
                                      title: l.desc,
                                      className: 'sw-ppt-layout-chip' + (on ? ' on' : ''),
                                      onClick: () => {
                                        switchLayout(l.id)
                                        setLayoutMenuOpen(false)
                                      },
                                    }, l.label)
                                  }),
                                ),
                              ),
                            )
                            : null,
                        ),
                        h('div', {
                          key: 'font-ctl',
                          style: { display: 'inline-flex', alignItems: 'center', gap: '5px' },
                        },
                          h('span', { className: 'sw-ppt-ctl-lbl', style: { fontSize: '11.5px', whiteSpace: 'nowrap' } }, '字号'),
                          h('div', { className: 'sw-ppt-fontctl' },
                            h('button', {
                              type: 'button',
                              className: 'sw-ppt-fontctl-btn',
                              title: '缩小本页字号 (-5%)',
                              disabled: activeEffScale <= PPT_FONT_SCALE_MIN + 0.001,
                              onClick: () => stepActiveFontScale(-0.05),
                            }, '−'),
                            h('button', {
                              type: 'button',
                              className: 'sw-ppt-fontctl-val' + (activeSlide.fontScale != null ? ' manual' : ''),
                              title: activeSlide.fontScale != null
                                ? `当前手动 ${Math.round(activeSlide.fontScale * 100)}%，点击恢复自动自适应（${Math.round(activeAutoScale * 100)}%）`
                                : `自动自适应字号（当前 ${Math.round(activeAutoScale * 100)}%）`,
                              onClick: resetActiveFontScale,
                            }, activeSlide.fontScale != null ? `${Math.round(activeSlide.fontScale * 100)}%` : '自动'),
                            h('button', {
                              type: 'button',
                              className: 'sw-ppt-fontctl-btn',
                              title: '放大本页字号 (+5%)',
                              disabled: activeEffScale >= PPT_FONT_SCALE_MAX - 0.001,
                              onClick: () => stepActiveFontScale(0.05),
                            }, '+'),
                          ),
                        ),
                      ]
                      : [
                        h('span', {
                          key: 'kind-badge',
                          style: {
                            fontSize: '11.5px',
                            color: '#64748b',
                            background: '#f1f5f9',
                            padding: '2px 8px',
                            borderRadius: '999px',
                          },
                        }, KIND_LABELS[activeSlide.kind] + '页'),
                        activeSlide.kind === 'toc'
                          ? h('div', {
                            key: 'toc-font-ctl',
                            style: { display: 'inline-flex', alignItems: 'center', gap: '5px' },
                          },
                            h('span', { className: 'sw-ppt-ctl-lbl', style: { fontSize: '11.5px', whiteSpace: 'nowrap' } }, '字号'),
                            h('div', { className: 'sw-ppt-fontctl' },
                              h('button', {
                                type: 'button',
                                className: 'sw-ppt-fontctl-btn',
                                title: '缩小目录字号 (-5%)',
                                disabled: activeEffScale <= PPT_FONT_SCALE_MIN + 0.001,
                                onClick: () => stepActiveFontScale(-0.05),
                              }, '−'),
                              h('button', {
                                type: 'button',
                                className: 'sw-ppt-fontctl-val' + (activeSlide.fontScale != null ? ' manual' : ''),
                                title: activeSlide.fontScale != null
                                  ? `当前手动 ${Math.round(activeSlide.fontScale * 100)}%，点击恢复默认`
                                  : '默认自适应字号',
                                onClick: resetActiveFontScale,
                              }, activeSlide.fontScale != null ? `${Math.round(activeSlide.fontScale * 100)}%` : '自动'),
                              h('button', {
                                type: 'button',
                                className: 'sw-ppt-fontctl-btn',
                                title: '放大目录字号 (+5%)',
                                disabled: activeEffScale >= PPT_FONT_SCALE_MAX - 0.001,
                                onClick: () => stepActiveFontScale(0.05),
                              }, '+'),
                            ),
                          )
                          : null,
                      ],
                  ),
                  h('div', { className: 'sw-ppt-subbar-r' },
                    h('div', { className: 'sw-ppt-seg', role: 'group', 'aria-label': '画面比例' },
                      ...PPT_ASPECT_RATIOS.map((ar) => {
                        const active = (deck.aspect ?? '16:9') === ar
                        const sp = PPT_ASPECT_SPECS[ar]
                        return h('button', {
                          key: ar,
                          type: 'button',
                          'aria-pressed': active,
                          className: 'sw-ppt-seg-btn' + (active ? ' on' : ''),
                          title: `切换画面比例为 ${sp.label}（${sp.desc}）`,
                          onClick: () => updateDeck((cur) => (cur.aspect === ar ? cur : { ...cur, aspect: ar })),
                        }, ar)
                      }),
                    ),
                    h('div', { className: 'sw-ppt-seg', role: 'tablist', 'aria-label': '预览视图模式' },
                      h('button', {
                        type: 'button',
                        role: 'tab',
                        'aria-selected': viewMode === 'single',
                        className: 'sw-ppt-seg-btn' + (viewMode === 'single' ? ' on' : ''),
                        title: '单页聚焦预览（支持滚轮与方向键翻页）',
                        onClick: () => setViewMode('single'),
                      }, '单页'),
                      h('button', {
                        type: 'button',
                        role: 'tab',
                        'aria-selected': viewMode === 'continuous',
                        className: 'sw-ppt-seg-btn' + (viewMode === 'continuous' ? ' on' : ''),
                        title: '连页滚动浏览全部幻灯片',
                        onClick: () => setViewMode('continuous'),
                      }, '连页'),
                    ),
                    h('div', { className: 'sw-ppt-zoom', role: 'group', 'aria-label': '页面缩放' },
                      h('div', { className: 'sw-ppt-seg' },
                        h('button', {
                          type: 'button',
                          className: 'sw-ppt-seg-btn' + (canvasFit === 'page' ? ' on' : ''),
                          'aria-pressed': canvasFit === 'page',
                          title: '按画布高度缩放，一屏完整预览当前幻灯片',
                          onClick: () => applyCanvasFit('page'),
                        }, '适页'),
                        h('button', {
                          type: 'button',
                          className: 'sw-ppt-seg-btn' + (canvasFit === 'width' ? ' on' : ''),
                          'aria-pressed': canvasFit === 'width',
                          title: '按画布宽度撑满显示，便于查看排版与文字细节',
                          onClick: () => applyCanvasFit('width'),
                        }, '适宽'),
                      ),
                      h('div', { className: 'sw-ppt-fontctl' },
                        h('button', {
                          type: 'button',
                          className: 'sw-ppt-fontctl-btn',
                          title: '缩小画布显示比例 (-10%)',
                          disabled: canvasFit === 'manual' && canvasZoom <= PPT_ZOOM_MIN + 0.001,
                          onClick: () => stepCanvasZoom(-PPT_ZOOM_STEP),
                        }, '−'),
                        h('button', {
                          type: 'button',
                          className: 'sw-ppt-fontctl-val' + (canvasFit === 'manual' ? ' manual' : ''),
                          title: canvasFit === 'manual'
                            ? `当前画布缩放 ${zoomPct}%（不影响导出尺寸），点击恢复适页 (100%)`
                            : '点击重置为适页 (100%)',
                          onClick: () => applyCanvasFit('page'),
                        }, String(zoomPct) + '%'),
                        h('button', {
                          type: 'button',
                          className: 'sw-ppt-fontctl-btn',
                          title: '放大画布显示比例 (+10%)',
                          disabled: canvasFit === 'manual' && canvasZoom >= PPT_ZOOM_MAX - 0.001,
                          onClick: () => stepCanvasZoom(PPT_ZOOM_STEP),
                        }, '+'),
                      ),
                    ),
                    h('div', { className: 'sw-ppt-pager' },
                      h('button', {
                        type: 'button',
                        className: 'sw-ppt-pager-btn',
                        title: '上一页',
                        disabled: activeSlideIndex <= 0,
                        onClick: () => goToSlideIndex(activeSlideIndex - 1),
                      }, '‹'),
                      h('span', { style: { minWidth: '46px', textAlign: 'center', fontWeight: 600 } },
                        String(activeSlideIndex + 1) + ' / ' + String(deck.slides.length)),
                      h('button', {
                        type: 'button',
                        className: 'sw-ppt-pager-btn',
                        title: '下一页',
                        disabled: activeSlideIndex >= deck.slides.length - 1,
                        onClick: () => goToSlideIndex(activeSlideIndex + 1),
                      }, '›'),
                    ),
                  ),
                ),
              )
              : null,
            isCurrentStale && activeSlide != null
              ? h('div', { className: 'sw-ppt-stalebar' },
                h('span', null, '绑定的方案来源章节正文已更新，本页内容可能已滞后。'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: busy,
                  onClick: () => { void doGenerateSingle(activeSlide.id) },
                }, '重新生成同步'),
              )
              : null,
            viewMode === 'single'
              ? h('div', {
                ref: singleStageRef,
                className: 'sw-ppt-stage-single',
                onWheel: handleSingleStageWheel,
              },
                activeSlide != null
                  ? h('div', {
                    style: {
                      width: String(slideDisplayW) + 'px',
                      maxWidth: canvasFit === 'manual' ? 'none' : '100%',
                      flexShrink: 0,
                      margin: 'auto',
                    },
                  },
                    h(PptCanvas, {
                      deck,
                      slide: activeSlide,
                      slideIndex: activeSlideIndex,
                      totalSlides: deck.slides.length,
                      formVars,
                      themeSpec: curTheme,
                      resolveImageUrl,
                    }),
                  )
                  : null,
              )
              : h('div', {
                ref: contScrollRef,
                className: 'sw-ppt-stage-cont',
                onScroll: handleContinuousScroll,
              },
                ...deck.slides.map((s, idx) => {
                  const selected = activeSlide?.id === s.id
                  const displayTitle = resolvePptTemplateText(s.title, formVars) || s.title
                  return h('div', {
                    key: s.id,
                    ref: (el: HTMLDivElement | null) => {
                      if (el != null) contCardElsRef.current.set(s.id, el)
                      else contCardElsRef.current.delete(s.id)
                    },
                    className: 'sw-ppt-cont-item' + (selected ? ' on' : ''),
                    style: {
                      width: String(slideDisplayW) + 'px',
                      maxWidth: canvasFit === 'manual' ? 'none' : '100%',
                      flexShrink: 0,
                      margin: '0 auto',
                    },
                    onClick: () => selectSlideById(s.id, { scrollContinuous: false }),
                  },
                    h('div', { className: 'sw-ppt-cont-meta' },
                      h('span', { className: 'sw-ppt-cont-badge' },
                        String(idx + 1).padStart(2, '0') + ' · ' + KIND_LABELS[s.kind],
                        s.kind === 'content'
                          ? h('span', { style: { fontWeight: 500, color: '#64748b' } },
                            '· ' + (PPT_LAYOUTS.find((l) => l.id === s.layout)?.label ?? '卡片'))
                          : null,
                      ),
                      h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '65%', color: '#64748b' } },
                        displayTitle),
                    ),
                    h(PptCanvas, {
                      deck,
                      slide: s,
                      slideIndex: idx,
                      totalSlides: deck.slides.length,
                      formVars,
                      themeSpec: curTheme,
                      resolveImageUrl,
                    }),
                  )
                }),
              ),
            // 底部可折叠演讲备注（默认按内容自动调高，顶部全宽分隔条支持上下拖拽固定高度与双击恢复自动高度）
            activeSlide != null
              ? h('div', {
                style: {
                  background: '#ffffff',
                  borderTop: '1px solid #e2e8f0',
                  flexShrink: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  height: notesOpen ? (String(resolvedNotesH) + 'px') : undefined,
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                },
              },
                h('div', {
                  className: 'sw-ppt-notes-resizer' + (notesDragging ? ' is-dragging' : ''),
                  role: 'separator',
                  'aria-orientation': 'horizontal',
                  'aria-label': '调整演讲备注高度',
                  title: '上下拖动调整演讲备注高度；双击恢复自动高度',
                  onPointerDown: startNotesDrag,
                  onDoubleClick: resetNotesAutoHeight,
                }),
                h('button', {
                  ref: notesHeadRef,
                  type: 'button',
                  onClick: () => setNotesOpen((v) => !v),
                  style: {
                    width: '100%',
                    border: 'none',
                    background: 'transparent',
                    padding: '4px 14px 6px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    fontSize: '12px',
                    fontWeight: 600,
                    color: '#334155',
                    flexShrink: 0,
                  },
                },
                  h('span', null, '演讲备注（Speaker Notes）'),
                  h('span', { style: { fontSize: '11px', color: '#64748b' } }, notesOpen ? '收起 ▾' : '展开 ▴'),
                ),
                notesOpen
                  ? h('div', {
                    style: {
                      padding: '0 14px 10px',
                      flex: 1,
                      minHeight: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      boxSizing: 'border-box',
                    },
                  },
                    h('textarea', {
                      ref: notesTextareaRef,
                      className: 'sw-input',
                      rows: 2,
                      style: {
                        width: '100%',
                        flex: 1,
                        minHeight: 0,
                        fontSize: '12.5px',
                        lineHeight: 1.5,
                        resize: 'none',
                        boxSizing: 'border-box',
                        overflowY: 'auto',
                      },
                      placeholder: '在此填写本页口语化汇报词与讲解提示（AI 生成内容页时也会自动同步生成演讲备注）',
                      value: activeSlide.speakerNotes ?? '',
                      onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, speakerNotes: e.target.value }), { coalesceKey: 'text:' + activeSlide.id }),
                    }),
                  )
                  : null,
              )
              : null,
            )
            : null,

          // 右栏：属性与 AI 控制面板
          !isMobile || mobileTab === 'edit' ? renderRightInspector() : null,
        ),
    planModalOpen && deck != null
      ? h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '按章节智能拆页规划',
        onClick: (e: { target: unknown; currentTarget: unknown }) => {
          if (e.target === e.currentTarget && !planLoading && !planSubmitting) setPlanModalOpen(false)
        },
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 62,
          background: 'rgba(15, 23, 42, 0.42)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
        },
      },
        h('div', {
          style: {
            width: 'min(680px, 100%)',
            maxHeight: '86vh',
            background: '#ffffff',
            borderRadius: '12px',
            border: '1px solid #e2e8f0',
            boxShadow: '0 20px 50px rgba(15,23,42,0.18)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          },
        },
          // 弹层顶栏
          h('div', {
            style: {
              padding: '14px 18px',
              borderBottom: '1px solid #e2e8f0',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              flexShrink: 0,
            },
          },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
              h('span', { style: { fontSize: '15px', fontWeight: 700, color: '#0f172a' } }, '✨ 按章节智能拆页规划'),
              h('span', {
                style: {
                  fontSize: '11px',
                  padding: '2px 7px',
                  borderRadius: '999px',
                  background: '#f1f5f9',
                  color: '#475569',
                },
              }, planStep === 1 ? '步骤 1/2 · 选章节与密度' : '步骤 2/2 · 确认分镜草案'),
            ),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: planLoading || planSubmitting,
              onClick: () => setPlanModalOpen(false),
            }, '×'),
          ),

          planErr !== ''
            ? h('div', { className: 'sw-ferr', role: 'alert', style: { margin: '10px 18px 0', flexShrink: 0 } }, planErr)
            : null,

          // 弹层主体
          planStep === 1
            ? h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '12px' } },
              h('div', { style: { fontSize: '12px', color: '#475569', lineHeight: 1.5 } },
                '勾选 1 个或多个方案章节（或整章模块），AI 将根据真实正文体量、小节条目数与已有图件，自动规划合理的页数、推荐版式与页间不重复的分工。'),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                h('input', {
                  className: 'sw-input',
                  style: { flex: 1, fontSize: '12.5px', padding: '5px 9px' },
                  placeholder: '搜索章节或模块名称…',
                  value: planSearch,
                  onInput: (e: { target: { value: string } }) => setPlanSearch(e.target.value),
                }),
                h('span', { style: { fontSize: '12px', color: '#475569', flexShrink: 0 } },
                  '已选 ' + String(planUnitIds.length) + ' 节'),
                planUnitIds.length > 0
                  ? h('button', { type: 'button', className: 'sw-mini', onClick: () => setPlanUnitIds([]) }, '清空')
                  : null,
              ),
              // 方案目录树
              h('div', {
                style: {
                  border: '1px solid #e2e8f0',
                  borderRadius: '8px',
                  maxHeight: '260px',
                  overflow: 'auto',
                  padding: '8px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  background: '#f8fafc',
                },
              },
                planChapterGroups.length === 0
                  ? h('div', { className: 'sw-dim', style: { fontSize: '12px', padding: '12px', textAlign: 'center' } }, '未找到匹配的方案章节')
                  : planChapterGroups.map((g) => {
                    const ids = g.items.map((x) => x.id)
                    const allChecked = ids.length > 0 && ids.every((id) => planUnitIds.includes(id))
                    const someChecked = !allChecked && ids.some((id) => planUnitIds.includes(id))
                    return h('div', {
                      key: g.groupKey,
                      style: {
                        background: '#ffffff',
                        border: '1px solid #e2e8f0',
                        borderRadius: '7px',
                        padding: '7px 9px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                      },
                    },
                      h('label', {
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: '7px',
                          cursor: 'pointer',
                          fontSize: '12.5px',
                          fontWeight: 700,
                          color: '#0f172a',
                          paddingBottom: '4px',
                          borderBottom: '1px solid #f1f5f9',
                        },
                      },
                        h('input', {
                          type: 'checkbox',
                          checked: allChecked,
                          ref: (el: HTMLInputElement | null) => { if (el != null) el.indeterminate = someChecked },
                          onChange: () => togglePlanGroup(ids),
                        }),
                        h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, g.groupTitle),
                        h('span', { style: { fontSize: '10.5px', fontWeight: 500, color: '#059669', flexShrink: 0 } },
                          `有稿 ${g.contentCount}/${g.items.length}`),
                        g.imageCount > 0
                          ? h('span', {
                            style: {
                              fontSize: '10.5px',
                              fontWeight: 600,
                              padding: '1px 6px',
                              borderRadius: '999px',
                              background: '#eff6ff',
                              color: '#1d4ed8',
                              flexShrink: 0,
                            },
                          }, `含图 ${g.imageCount}`)
                          : null,
                      ),
                      ...g.items.map((c) => {
                        const checked = planUnitIds.includes(c.id)
                        const imgCnt = chapterImgCounts.get(c.id) ?? 0
                        return h('label', {
                          key: c.id,
                          style: {
                            display: 'flex',
                            alignItems: 'center',
                            gap: '7px',
                            padding: '3px 4px 3px 20px',
                            borderRadius: '5px',
                            cursor: 'pointer',
                            fontSize: '12px',
                            background: checked ? '#eff6ff' : 'transparent',
                          },
                        },
                          h('input', {
                            type: 'checkbox',
                            checked,
                            onChange: () => togglePlanUnit(c.id),
                          }),
                          h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#1e293b' } },
                            (c.headingNum ? c.headingNum + ' ' : '') + c.title),
                          imgCnt > 0
                            ? h('span', {
                              style: {
                                fontSize: '10px',
                                padding: '1px 5px',
                                borderRadius: '4px',
                                background: '#fef3c7',
                                color: '#92400e',
                                flexShrink: 0,
                              },
                            }, `含图 ${imgCnt}`)
                            : null,
                          c.hasContent
                            ? h('span', { style: { fontSize: '10.5px', color: '#059669', flexShrink: 0 } }, '有稿')
                            : h('span', { style: { fontSize: '10.5px', color: '#94a3b8', flexShrink: 0 } }, '空'),
                        )
                      }),
                    )
                  }),
              ),
              // 密度偏好 + 章首过渡页
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                h('div', { style: { fontSize: '12px', fontWeight: 700, color: '#334155' } }, '拆页密度'),
                h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' } },
                  ...([
                    { id: 'auto' as const, label: '自动按体量', desc: '推荐 · 按字数与图件拆 2–6 页' },
                    { id: 'compact' as const, label: '精简 (1–3 页)', desc: '高层概览 · 合并次要子项' },
                    { id: 'detailed' as const, label: '详尽 (4–8 页)', desc: '充分展开各子系统与专题' },
                  ]).map((opt) => {
                    const on = planDensity === opt.id
                    return h('button', {
                      key: opt.id,
                      type: 'button',
                      onClick: () => setPlanDensity(opt.id),
                      style: {
                        textAlign: 'left',
                        padding: '8px 10px',
                        borderRadius: '7px',
                        cursor: 'pointer',
                        border: on ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                        background: on ? '#eff6ff' : '#ffffff',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '2px',
                      },
                    },
                      h('span', { style: { fontSize: '12px', fontWeight: 700, color: on ? '#1d4ed8' : '#0f172a' } }, opt.label),
                      h('span', { style: { fontSize: '11px', color: '#64748b' } }, opt.desc),
                    )
                  }),
                ),
                h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#334155', cursor: 'pointer', marginTop: '2px' } },
                  h('input', {
                    type: 'checkbox',
                    checked: planIncludeDivider,
                    onChange: (e: { target: { checked: boolean } }) => setPlanIncludeDivider(e.target.checked),
                  }),
                  '章首插入过渡页（自动在所选大章前配 1 页深色章节过渡页）',
                ),
              ),
            )
            : h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '10px' } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
                h('div', { style: { fontSize: '12.5px', color: '#334155', fontWeight: 600 } },
                  `已规划 ${planDrafts.length} 页分镜（已勾选 ${planDrafts.filter((d) => d.selected).length} 页`
                  + (planMeta != null ? ` · 来源 ${planMeta.totalChars} 字 / ${planMeta.imageCount} 图` : '') + '）'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: planSubmitting,
                  onClick: () => { setPlanStep(1); setPlanErr('') },
                }, '← 返回重选'),
              ),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } },
                ...planDrafts.map((d, idx) => {
                  const layoutLabel = PPT_LAYOUTS.find((l) => l.id === d.recommendedLayout)?.label ?? d.recommendedLayout
                  const imgName = d.image?.rel ? (d.image.rel.split('/').pop() ?? d.image.rel) : ''
                  return h('div', {
                    key: d.key,
                    style: {
                      border: d.selected ? '1px solid #cbd5e1' : '1px dashed #e2e8f0',
                      borderRadius: '8px',
                      padding: '9px 10px',
                      background: d.selected ? '#ffffff' : '#f8fafc',
                      opacity: d.selected ? 1 : 0.6,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    },
                  },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                      h('input', {
                        type: 'checkbox',
                        checked: d.selected,
                        onChange: (e: { target: { checked: boolean } }) => setPlanDrafts((prev) => prev.map((x) => (
                          x.key === d.key ? { ...x, selected: e.target.checked } : x
                        ))),
                      }),
                      h('span', { style: { fontSize: '11px', fontWeight: 700, color: '#64748b', minWidth: '20px' } },
                        String(idx + 1).padStart(2, '0')),
                      h('span', {
                        style: {
                          fontSize: '10.5px',
                          padding: '1px 6px',
                          borderRadius: '4px',
                          background: d.kind === 'section' ? '#e2e8f0' : '#eff6ff',
                          color: d.kind === 'section' ? '#334155' : '#1d4ed8',
                          fontWeight: 600,
                          flexShrink: 0,
                        },
                      }, d.kind === 'section' ? '过渡页' : layoutLabel),
                      h('input', {
                        className: 'sw-input',
                        style: { flex: 1, fontSize: '12.5px', fontWeight: 600, padding: '3px 7px' },
                        value: d.title,
                        onInput: (e: { target: { value: string } }) => setPlanDrafts((prev) => prev.map((x) => (
                          x.key === d.key ? { ...x, title: e.target.value } : x
                        ))),
                      }),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        title: '移除此页草案',
                        onClick: () => setPlanDrafts((prev) => prev.filter((x) => x.key !== d.key)),
                      }, '×'),
                    ),
                    d.kind === 'content'
                      ? h('div', { style: { paddingLeft: '24px', display: 'flex', flexDirection: 'column', gap: '4px' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                          h('span', { style: { fontSize: '11px', color: '#64748b' } }, '章节：' + d.sectionTitle),
                          imgName !== ''
                            ? h('span', {
                              title: d.image?.rel,
                              style: {
                                fontSize: '10.5px',
                                padding: '1px 6px',
                                borderRadius: '999px',
                                background: '#ecfdf5',
                                border: '1px solid #a7f3d0',
                                color: '#047857',
                                fontWeight: 600,
                              },
                            }, '已匹配图件：' + imgName)
                            : null,
                        ),
                        h('div', { style: { fontSize: '11.5px', color: '#475569', lineHeight: 1.45 } }, d.aiPrompt),
                      )
                      : null,
                  )
                }),
              ),
              // 插入位置选择
              h('div', {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: '14px',
                  paddingTop: '6px',
                  borderTop: '1px solid #f1f5f9',
                  fontSize: '12px',
                  color: '#334155',
                },
              },
                h('span', { style: { fontWeight: 600 } }, '插入位置：'),
                h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: 'pointer' } },
                  h('input', {
                    type: 'radio',
                    name: 'sw-ppt-plan-insert',
                    checked: planInsertPos === 'before-ending',
                    onChange: () => setPlanInsertPos('before-ending'),
                  }),
                  '致谢页之前（默认）',
                ),
                h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: 'pointer' } },
                  h('input', {
                    type: 'radio',
                    name: 'sw-ppt-plan-insert',
                    checked: planInsertPos === 'after-current',
                    onChange: () => setPlanInsertPos('after-current'),
                  }),
                  '当前页之后',
                ),
              ),
            ),

          // 弹层底栏按钮
          h('div', {
            style: {
              padding: '12px 18px',
              borderTop: '1px solid #e2e8f0',
              background: '#f8fafc',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: '8px',
              flexShrink: 0,
            },
          },
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: planLoading || planSubmitting,
              onClick: () => setPlanModalOpen(false),
            }, '取消'),
            planStep === 1
              ? h('button', {
                type: 'button',
                className: 'sw-btn pri',
                disabled: planUnitIds.length === 0 || planLoading,
                onClick: () => { void doRunPlanChapters() },
              }, planLoading ? 'AI 正在分析章节体量…' : '✨ 智能规划页数')
              : h('div', { style: { display: 'flex', gap: '8px' } },
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: planSubmitting || planDrafts.every((d) => !d.selected),
                  onClick: () => { void doApplyPlanDrafts(false) },
                }, planSubmitting ? '加入中…' : '仅加入目录'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: planSubmitting || planDrafts.every((d) => !d.selected),
                  onClick: () => { void doApplyPlanDrafts(true) },
                }, planSubmitting ? '正在加入并生成…' : '加入目录并生成全部'),
              ),
          ),
        ),
      )
      : null,
    themeModalOpen
      ? (() => {
        const coverPreviewUrl = themeCoverLogoDataUrl !== ''
          ? themeCoverLogoDataUrl
          : (!themeClearCoverLogo ? themeExistingCoverLogoUrl : '')
        const endingPreviewUrl = themeEndingLogoDataUrl !== ''
          ? themeEndingLogoDataUrl
          : (!themeClearEndingLogo ? themeExistingEndingLogoUrl : '')
        const contentPreviewUrl = themeContentLogoDataUrl !== ''
          ? themeContentLogoDataUrl
          : (!themeClearContentLogo ? themeExistingContentLogoUrl : '')
        return h('div', {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '自定义主题与 Logo',
          onClick: (e: { target: unknown; currentTarget: unknown }) => {
            if (e.target === e.currentTarget && !themeBusy) setThemeModalOpen(false)
          },
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 64,
            background: 'rgba(15, 23, 42, 0.42)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          },
        },
          h('div', {
            style: {
              width: 'min(560px, 100%)',
              maxHeight: '88vh',
              background: '#ffffff',
              borderRadius: '12px',
              border: '1px solid #e2e8f0',
              boxShadow: '0 20px 50px rgba(15,23,42,0.18)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            },
          },
            h('div', {
              style: {
                padding: '13px 16px',
                borderBottom: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
              },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                h('span', { style: { fontSize: '14px', fontWeight: 700, color: '#0f172a' } },
                  themeEditId !== '' ? '编辑自定义主题' : '自定义主题与 Logo'),
                themeEditId !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    disabled: themeBusy,
                    onClick: () => openThemeModal(),
                  }, '+ 新建主题')
                  : null,
              ),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: themeBusy,
                'aria-label': '关闭',
                onClick: () => setThemeModalOpen(false),
              }, '×'),
            ),
            h('div', { style: { padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '12px', overflow: 'auto' } },
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                h('label', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '主题名称 *'),
                h('input', {
                  className: 'sw-input',
                  placeholder: '例如：白底雅红专属汇报主题',
                  value: themeName,
                  onInput: (e: { target: { value: string } }) => setThemeName(e.target.value),
                }),
              ),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
                h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '封面风格'),
                h('div', { style: { display: 'inline-flex', background: '#f1f5f9', padding: '2px', borderRadius: '6px', gap: '2px' } },
                  h('button', {
                    type: 'button',
                    onClick: () => setThemeCoverStyle('light'),
                    style: {
                      border: 'none',
                      borderRadius: '4px',
                      padding: '4px 10px',
                      fontSize: '11.5px',
                      fontWeight: themeCoverStyle === 'light' ? 700 : 500,
                      cursor: 'pointer',
                      background: themeCoverStyle === 'light' ? '#ffffff' : 'transparent',
                      color: themeCoverStyle === 'light' ? '#0f172a' : '#64748b',
                    },
                  }, '白底浅色封面'),
                  h('button', {
                    type: 'button',
                    onClick: () => setThemeCoverStyle('dark'),
                    style: {
                      border: 'none',
                      borderRadius: '4px',
                      padding: '4px 10px',
                      fontSize: '11.5px',
                      fontWeight: themeCoverStyle === 'dark' ? 700 : 500,
                      cursor: 'pointer',
                      background: themeCoverStyle === 'dark' ? '#ffffff' : 'transparent',
                      color: themeCoverStyle === 'dark' ? '#0f172a' : '#64748b',
                    },
                  }, '深色背景封面'),
                ),
              ),
              h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px' } },
                (() => {
                  const parsedPrimary = parseColorInputToHex(themePrimary)
                  if (parsedPrimary != null) themePrimaryPickerRef.current = parsedPrimary
                  const pickerPrimary = parsedPrimary ?? themePrimaryPickerRef.current
                  const applyPrimaryPicker = (v: string): void => {
                    const hex = parseColorInputToHex(v)
                    if (hex != null) {
                      themePrimaryDirtyRef.current = hex
                      setThemePrimary(hex)
                    }
                  }
                  const flushPrimaryRecent = (): void => {
                    if (themePrimaryDirtyRef.current != null) {
                      const hex = themePrimaryDirtyRef.current
                      themePrimaryDirtyRef.current = null
                      recordRecentColor(hex)
                    }
                  }
                  const normalizePrimary = (v: string): void => {
                    const hex = parseColorInputToHex(v)
                    if (hex != null) {
                      themePrimaryDirtyRef.current = null
                      recordRecentColor(hex)
                      if (hex !== v) setThemePrimary(hex)
                    }
                  }
                  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                    h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '主品牌色'),
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                      h('input', {
                        type: 'color',
                        value: pickerPrimary,
                        onInput: (e: { target: { value: string } }) => applyPrimaryPicker(e.target.value),
                        onChange: (e: { target: { value: string } }) => applyPrimaryPicker(e.target.value),
                        onBlur: flushPrimaryRecent,
                        style: { width: '32px', height: '28px', border: '1px solid #cbd5e1', borderRadius: '4px', padding: '1px', cursor: 'pointer' },
                      }),
                      h('input', {
                        className: 'sw-input',
                        style: { flex: 1, fontSize: '12px' },
                        placeholder: '#RRGGBB 或 R,G,B',
                        value: themePrimary,
                        onInput: (e: { target: { value: string } }) => setThemePrimary(e.target.value),
                        onChange: (e: { target: { value: string } }) => setThemePrimary(e.target.value),
                        onBlur: (e: { target: { value: string } }) => normalizePrimary(e.target.value),
                        onKeyDown: (e: { key: string; preventDefault(): void; target: { value: string } }) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            normalizePrimary(e.target.value)
                          }
                        },
                      }),
                    ),
                    recentColors.length > 0
                      ? h('div', { className: 'sw-flt-recent-sec sw-flt-recent-inline' },
                        h('div', { className: 'sw-flt-recent-head' },
                          h('span', { className: 'sw-flt-recent-lbl' }, '最近使用'),
                          h('button', {
                            type: 'button',
                            className: 'sw-flt-recent-clr',
                            onClick: () => clearRecentColors(),
                          }, '清空'),
                        ),
                        h('div', { className: 'sw-flt-recent-row' },
                          ...recentColors.map((hex) => h('button', {
                            key: 'ppt-p-' + hex,
                            type: 'button',
                            className: 'sw-flt-swatch' + (parsedPrimary === hex ? ' on' : ''),
                            title: formatHexWithRgbTitle(hex),
                            style: { width: '18px', height: '18px', backgroundColor: hex },
                            onClick: () => {
                              themePrimaryDirtyRef.current = null
                              setThemePrimary(hex)
                              recordRecentColor(hex)
                            },
                          })),
                        ),
                      )
                      : null,
                  )
                })(),
                (() => {
                  const parsedAccent = parseColorInputToHex(themeAccent)
                  if (parsedAccent != null) themeAccentPickerRef.current = parsedAccent
                  const pickerAccent = parsedAccent ?? themeAccentPickerRef.current
                  const applyAccentPicker = (v: string): void => {
                    const hex = parseColorInputToHex(v)
                    if (hex != null) {
                      themeAccentDirtyRef.current = hex
                      setThemeAccent(hex)
                    }
                  }
                  const flushAccentRecent = (): void => {
                    if (themeAccentDirtyRef.current != null) {
                      const hex = themeAccentDirtyRef.current
                      themeAccentDirtyRef.current = null
                      recordRecentColor(hex)
                    }
                  }
                  const normalizeAccent = (v: string): void => {
                    const hex = parseColorInputToHex(v)
                    if (hex != null) {
                      themeAccentDirtyRef.current = null
                      recordRecentColor(hex)
                      if (hex !== v) setThemeAccent(hex)
                    }
                  }
                  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                    h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '强调辅色'),
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                      h('input', {
                        type: 'color',
                        value: pickerAccent,
                        onInput: (e: { target: { value: string } }) => applyAccentPicker(e.target.value),
                        onChange: (e: { target: { value: string } }) => applyAccentPicker(e.target.value),
                        onBlur: flushAccentRecent,
                        style: { width: '32px', height: '28px', border: '1px solid #cbd5e1', borderRadius: '4px', padding: '1px', cursor: 'pointer' },
                      }),
                      h('input', {
                        className: 'sw-input',
                        style: { flex: 1, fontSize: '12px' },
                        placeholder: '#RRGGBB 或 R,G,B',
                        value: themeAccent,
                        onInput: (e: { target: { value: string } }) => setThemeAccent(e.target.value),
                        onChange: (e: { target: { value: string } }) => setThemeAccent(e.target.value),
                        onBlur: (e: { target: { value: string } }) => normalizeAccent(e.target.value),
                        onKeyDown: (e: { key: string; preventDefault(): void; target: { value: string } }) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            normalizeAccent(e.target.value)
                          }
                        },
                      }),
                    ),
                    recentColors.length > 0
                      ? h('div', { className: 'sw-flt-recent-sec sw-flt-recent-inline' },
                        h('div', { className: 'sw-flt-recent-head' },
                          h('span', { className: 'sw-flt-recent-lbl' }, '最近使用'),
                          h('button', {
                            type: 'button',
                            className: 'sw-flt-recent-clr',
                            onClick: () => clearRecentColors(),
                          }, '清空'),
                        ),
                        h('div', { className: 'sw-flt-recent-row' },
                          ...recentColors.map((hex) => h('button', {
                            key: 'ppt-a-' + hex,
                            type: 'button',
                            className: 'sw-flt-swatch' + (parsedAccent === hex ? ' on' : ''),
                            title: formatHexWithRgbTitle(hex),
                            style: { width: '18px', height: '18px', backgroundColor: hex },
                            onClick: () => {
                              themeAccentDirtyRef.current = null
                              setThemeAccent(hex)
                              recordRecentColor(hex)
                            },
                          })),
                        ),
                      )
                      : null,
                  )
                })(),
              ),
              // 3 处独立 Logo 上传区（全部使用显式 useRef + button onClick，杜绝 label 隐式触发失效）
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                // 1. 封面页 Logo
                h('div', {
                  style: {
                    border: '1px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '9px 11px',
                    background: '#f8fafc',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '7px',
                  },
                },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
                    h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#0f172a' } }, '1. 封面页 Logo'),
                    h('span', { className: 'sw-dim', style: { fontSize: '11px' } }, '支持 PNG / JPG / SVG'),
                  ),
                  h('input', {
                    ref: coverLogoInputRef,
                    type: 'file',
                    accept: '.png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml',
                    style: { display: 'none' },
                    disabled: themeBusy,
                    onChange: (e: { target: { files: FileList | null; value: string } }) => {
                      const f = e.target.files?.[0] ?? null
                      if (f != null) void handlePickThemeLogo('cover', f)
                      e.target.value = ''
                    },
                  }),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      disabled: themeBusy,
                      onClick: () => coverLogoInputRef.current?.click(),
                    }, coverPreviewUrl !== '' ? '更换封面 Logo' : '上传封面 Logo'),
                    coverPreviewUrl !== ''
                      ? h('button', {
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: themeBusy,
                        onClick: () => {
                          setThemeCoverLogoDataUrl('')
                          setThemeCoverLogoFileName('')
                          setThemeClearCoverLogo(true)
                        },
                      }, '清除')
                      : null,
                    coverPreviewUrl !== ''
                      ? h('img', {
                        src: coverPreviewUrl,
                        alt: '封面页 Logo 预览',
                        style: { maxHeight: '32px', maxWidth: '150px', objectFit: 'contain', border: '1px solid #e2e8f0', borderRadius: '4px', padding: '2px 5px', background: '#ffffff' },
                      })
                      : h('span', { className: 'sw-dim', style: { fontSize: '11.5px' } }, '未设置'),
                  ),
                ),
                // 2. 末页（结束页）Logo
                h('div', {
                  style: {
                    border: '1px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '9px 11px',
                    background: '#f8fafc',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '7px',
                  },
                },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                    h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#0f172a' } }, '2. 末页（结束页）Logo'),
                    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', color: '#334155', cursor: 'pointer', userSelect: 'none' } },
                      h('input', {
                        type: 'checkbox',
                        checked: themeEndingSameAsCover,
                        disabled: themeBusy,
                        onChange: (e: { target: { checked: boolean } }) => {
                          setThemeEndingSameAsCover(e.target.checked)
                          setThemeErr('')
                        },
                      }),
                      '与封面共用 Logo',
                    ),
                  ),
                  h('input', {
                    ref: endingLogoInputRef,
                    type: 'file',
                    accept: '.png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml',
                    style: { display: 'none' },
                    disabled: themeBusy,
                    onChange: (e: { target: { files: FileList | null; value: string } }) => {
                      const f = e.target.files?.[0] ?? null
                      if (f != null) void handlePickThemeLogo('ending', f)
                      e.target.value = ''
                    },
                  }),
                  themeEndingSameAsCover
                    ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                      h('span', { className: 'sw-dim', style: { fontSize: '11.5px' } },
                        coverPreviewUrl !== '' ? '末页将自动复用封面页 Logo' : '已设为与封面共用（上传封面 Logo 后自动生效）'),
                      coverPreviewUrl !== ''
                        ? h('img', {
                          src: coverPreviewUrl,
                          alt: '末页复用封面 Logo 预览',
                          style: { maxHeight: '24px', maxWidth: '110px', objectFit: 'contain', border: '1px solid #e2e8f0', borderRadius: '4px', padding: '1px 4px', background: '#ffffff', opacity: 0.85 },
                        })
                        : null,
                    )
                    : h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: themeBusy,
                        onClick: () => endingLogoInputRef.current?.click(),
                      }, endingPreviewUrl !== '' ? '更换末页 Logo' : '上传末页 Logo'),
                      endingPreviewUrl !== ''
                        ? h('button', {
                          type: 'button',
                          className: 'sw-mini danger',
                          disabled: themeBusy,
                          onClick: () => {
                            setThemeEndingLogoDataUrl('')
                            setThemeEndingLogoFileName('')
                            setThemeClearEndingLogo(true)
                          },
                        }, '清除')
                        : null,
                      endingPreviewUrl !== ''
                        ? h('img', {
                          src: endingPreviewUrl,
                          alt: '末页 Logo 预览',
                          style: { maxHeight: '32px', maxWidth: '150px', objectFit: 'contain', border: '1px solid #e2e8f0', borderRadius: '4px', padding: '2px 5px', background: '#ffffff' },
                        })
                        : h('span', { className: 'sw-dim', style: { fontSize: '11.5px' } }, '未设置（末页不显示 Logo）'),
                    ),
                ),
                // 3. 内容页角标 Logo（目录 / 过渡 / 内容页）
                h('div', {
                  style: {
                    border: '1px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '9px 11px',
                    background: '#f8fafc',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '7px',
                  },
                },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                    h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#0f172a' } }, '3. 内容页角标 Logo（目录 / 过渡 / 内容页）'),
                    h('div', { style: { display: 'inline-flex', background: '#e2e8f0', padding: '2px', borderRadius: '6px', gap: '2px' } },
                      h('button', {
                        type: 'button',
                        disabled: themeBusy,
                        onClick: () => setThemeContentLogoAlign('right'),
                        style: {
                          border: 'none',
                          borderRadius: '4px',
                          padding: '2px 8px',
                          fontSize: '11px',
                          fontWeight: themeContentLogoAlign === 'right' ? 700 : 500,
                          cursor: 'pointer',
                          background: themeContentLogoAlign === 'right' ? '#ffffff' : 'transparent',
                          color: themeContentLogoAlign === 'right' ? '#0f172a' : '#64748b',
                        },
                      }, '右上角'),
                      h('button', {
                        type: 'button',
                        disabled: themeBusy,
                        onClick: () => setThemeContentLogoAlign('left'),
                        style: {
                          border: 'none',
                          borderRadius: '4px',
                          padding: '2px 8px',
                          fontSize: '11px',
                          fontWeight: themeContentLogoAlign === 'left' ? 700 : 500,
                          cursor: 'pointer',
                          background: themeContentLogoAlign === 'left' ? '#ffffff' : 'transparent',
                          color: themeContentLogoAlign === 'left' ? '#0f172a' : '#64748b',
                        },
                      }, '左上角'),
                    ),
                  ),
                  h('input', {
                    ref: contentLogoInputRef,
                    type: 'file',
                    accept: '.png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml',
                    style: { display: 'none' },
                    disabled: themeBusy,
                    onChange: (e: { target: { files: FileList | null; value: string } }) => {
                      const f = e.target.files?.[0] ?? null
                      if (f != null) void handlePickThemeLogo('content', f)
                      e.target.value = ''
                    },
                  }),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      disabled: themeBusy,
                      onClick: () => contentLogoInputRef.current?.click(),
                    }, contentPreviewUrl !== '' ? '更换角标 Logo' : '上传角标 Logo'),
                    contentPreviewUrl !== ''
                      ? h('button', {
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: themeBusy,
                        onClick: () => {
                          setThemeContentLogoDataUrl('')
                          setThemeContentLogoFileName('')
                          setThemeClearContentLogo(true)
                        },
                      }, '清除')
                      : null,
                    contentPreviewUrl !== ''
                      ? h('img', {
                        src: contentPreviewUrl,
                        alt: '内容页角标 Logo 预览',
                        style: { maxHeight: '28px', maxWidth: '140px', objectFit: 'contain', border: '1px solid #e2e8f0', borderRadius: '4px', padding: '2px 5px', background: '#ffffff' },
                      })
                      : h('span', { className: 'sw-dim', style: { fontSize: '11.5px' } }, '未设置（建议使用横版小角标）'),
                  ),
                ),
              ),
              themeErr !== '' ? h('div', { className: 'sw-ferr', role: 'alert' }, themeErr) : null,
              // 弹窗底部：已保存的自定义主题列表（随时回填编辑或删除）
              customThemes.length > 0
                ? h('div', {
                  style: {
                    border: '1px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '9px 11px',
                    background: '#f8fafc',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  },
                },
                  h('div', { style: { fontSize: '11.5px', fontWeight: 700, color: '#334155' } },
                    '已保存的自定义主题（' + String(customThemes.length) + '）'),
                  ...customThemes.map((t) => {
                    const active = deck?.themeId === t.id
                    const isEditing = themeEditId === t.id
                    const hasCover = Boolean(t.coverLogoUrl || t.logoUrl)
                    const hasEnding = Boolean(t.endingLogoUrl)
                    const hasContent = Boolean(t.contentLogoUrl)
                    const logoCount = (hasCover ? 1 : 0) + (hasEnding && t.endingSameAsCover === false ? 1 : 0) + (hasContent ? 1 : 0)
                    return h('div', {
                      key: t.id,
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '5px 7px',
                        borderRadius: '6px',
                        background: '#ffffff',
                        border: isEditing ? '1px solid #2563eb' : (active ? '1px solid #93c5fd' : '1px solid #e2e8f0'),
                      },
                    },
                      h('span', { className: 'sw-ppt-theme-dots' },
                        h('span', { className: 'sw-ppt-dot-lg', style: { background: t.coverBg, border: '1px solid rgba(15,23,42,0.18)' } }),
                        h('span', { className: 'sw-ppt-dot-sm', style: { background: t.coverAccent ?? t.accent } }),
                      ),
                      h('span', { style: { flex: 1, minWidth: 0, fontSize: '12px', fontWeight: 600, color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                        t.name),
                      logoCount > 0
                        ? h('span', { style: { fontSize: '10px', padding: '0 5px', borderRadius: '4px', background: '#eff6ff', color: '#1d4ed8', fontWeight: 600, flexShrink: 0 } },
                          logoCount > 1 ? `Logo×${logoCount}` : 'Logo')
                        : null,
                      h('button', {
                        type: 'button',
                        className: 'sw-mini' + (active ? ' on' : ''),
                        disabled: themeBusy,
                        onClick: () => {
                          updateDeck((cur) => ({ ...cur, themeId: t.id as PptThemeId }))
                          setThemeModalOpen(false)
                        },
                      }, active ? '已应用' : '应用'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini' + (isEditing ? ' on' : ''),
                        disabled: themeBusy,
                        title: '编辑配色与 Logo',
                        onClick: () => openThemeModal(t),
                      }, isEditing ? '编辑中' : '编辑'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: themeBusy,
                        title: '删除此自定义主题',
                        onClick: () => setDelThemeTarget(t),
                      }, '删除'),
                    )
                  }),
                )
                : null,
            ),
            h('div', {
              style: {
                padding: '11px 16px',
                borderTop: '1px solid #e2e8f0',
                background: '#f8fafc',
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '8px',
              },
            },
              h('button', {
                type: 'button',
                className: 'sw-btn',
                disabled: themeBusy,
                onClick: () => setThemeModalOpen(false),
              }, '取消'),
              h('button', {
                type: 'button',
                className: 'sw-btn pri',
                disabled: themeBusy || themeName.trim() === '',
                onClick: () => { void doSaveCustomTheme() },
              }, themeBusy ? '保存中…' : '保存并应用'),
            ),
          ),
        )
      })()
      : null,
    delThemeTarget != null
      ? h(ConfirmDialog, {
        title: '删除自定义 PPT 主题？',
        tone: 'danger',
        busy: themeBusy,
        cancelLabel: '取消',
        confirmLabel: '确认删除',
        body: h('div', { style: { fontSize: '13px', color: '#334155', lineHeight: 1.6 } },
          `确定删除自定义主题「${delThemeTarget.name}」？若当前 PPT 正在使用该主题，将自动回退为「政务深蓝」。`),
        onCancel: () => { if (!themeBusy) setDelThemeTarget(null) },
        onConfirm: () => { void doDeleteCustomTheme(delThemeTarget) },
      })
      : null,
    delConfirmOpen && deck != null
      ? h(ConfirmDialog, {
        title: isTemplateMode ? '删除全局 PPT 模板？' : '删除 PPT 汇报材料？',
        tone: 'danger',
        busy: deleting,
        cancelLabel: '取消',
        confirmLabel: '确认删除',
        body: h('div', { style: { fontSize: '13px', color: '#334155', lineHeight: 1.6 } },
          isTemplateMode
            ? `确定删除全局 PPT 模板「${deck.title}」？仅删全局模板库，不影响已有项目里的配套材料副本。`
            : `确定删除 PPT 汇报「${deck.title}」？将同时删除其全部页面数据（deck.json）与独立出稿节点。`),
        onCancel: () => { if (!deleting) setDelConfirmOpen(false) },
        onConfirm: () => {
          setDeleting(true)
          void Promise.resolve(props.onDeleteDeliverable?.(props.deliverableId))
            .finally(() => {
              setDeleting(false)
              setDelConfirmOpen(false)
            })
        },
      })
      : null,
  ]
}
