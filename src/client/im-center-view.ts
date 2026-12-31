/**
 * 工作台助手（IM 会话浮窗）主对话浮窗视图层纯渲染函数（零 Hook，从 ImCenterModal 拆出）。
 */
import { createElement as h } from 'react'
import { classifyImModelError } from '../im-error.js'
import { isMobileOrTabletShareEnv } from './dshm-file.js'
import { ArtPreview } from './mdview.js'
import { ModelEffortPicker } from './node-config-editors.js'
import { UiSelectMenu } from './ui-select-menu.js'
import { imRenderBlockKey, splitImHighlightSegments } from './im-search.js'
import {
  collectPrecedingReceiptFollowKeys,
  compactFollowActionLabel,
  isConfirmReceiptUserText,
  isPurePostReceiptAckBlock,
  parseConfirmSubNodeLeaves,
  resolveConfirmFollowUiAction,
  summarizeConfirmErrorMessage,
  uiActionResourceKeys,
  uiActionTargetKey,
  type ConfirmSubNodeLeafView,
} from './im-transcript.js'
import type { ChatUiActionView, ConfirmAutoReceiptOption, ConfirmFailureFeedbackInput, ConfirmLocalEntry, ImAttachmentView, ImCenterModalProps, ImDockSide, ImMessagesResp, ImProcessGroupView, ImTab, ImThreadView, ImToolSummaryView, ReadableToolArgsResult, SerialConfirmItemOutcome } from './im-center.js'

function renderImErrorCard(
  rawError: string,
  opts: {
    key: string
    canNewSession: boolean
    onNewSession: () => void
    model?: string
    contextTokens?: number
  },
): unknown {
  const info = classifyImModelError(rawError, {
    ...(opts.model != null && opts.model.trim() !== '' ? { model: opts.model.trim() } : {}),
    ...(typeof opts.contextTokens === 'number' && Number.isFinite(opts.contextTokens) && opts.contextTokens > 0
      ? { contextTokens: opts.contextTokens }
      : {}),
  })
  if (!info.isModelSide && info.code !== 'route_contract') {
    return h('div', { key: opts.key, className: 'sw-im-err', role: 'alert' },
      '回复失败：' + (info.detail || info.advice || rawError),
    )
  }
  const detailText = info.detail
  const isLongDetail = detailText.length > 160 || detailText.includes('\n') || info.code === 'route_contract'
  const compactDetail = isLongDetail
    ? ((detailText.split(/\r?\n/).find((line) => line.trim() !== '') ?? detailText).trim().slice(0, 136) + (detailText.length > 136 ? '…' : ''))
    : detailText

  return h('div', {
    key: opts.key,
    className: 'sw-im-err is-model-card' + (info.isModelSide ? '' : ' is-route-card'),
    role: 'alert',
    'data-error-code': info.code,
  },
    h('div', { className: 'sw-im-err-hd' },
      h('div', { className: 'sw-im-err-hd-l' },
        h('span', { className: 'sw-im-err-badge' }, info.badge),
        h('strong', { className: 'sw-im-err-title' }, info.title),
      ),
      info.suggestNewSession && opts.canNewSession
        ? h('button', {
          type: 'button',
          className: 'sw-im-err-act',
          title: '新建一条干净的日常会话继续对话',
          onClick: opts.onNewSession,
        }, '新建会话')
        : null,
    ),
    h('div', { className: 'sw-im-err-advice' }, info.advice),
    detailText !== ''
      ? (isLongDetail
        ? h('details', { className: 'sw-im-err-details' },
          h('summary', { className: 'sw-im-err-detail-sum', title: '点击展开完整脱敏报错信息' },
            '原始信息：' + compactDetail + '（展开详情）',
          ),
          h('pre', { className: 'sw-im-err-detail-pre' }, detailText),
        )
        : h('div', { className: 'sw-im-err-detail' }, '原始信息：' + detailText))
      : null,
  )
}

function formatImSpeedMetricTitle(m: {
  turns: number
  steps: number
  tokPerSec: number
  lastTokPerSec?: number
}): string {
  const lines = [`对话统计：${m.turns} 轮 ${m.steps} 步`]
  if (m.tokPerSec > 0) {
    if (typeof m.lastTokPerSec === 'number' && Number.isFinite(m.lastTokPerSec) && m.lastTokPerSec > 0) {
      lines.push(`最近一步吐字速度：${m.lastTokPerSec} tok/s`)
    }
    lines.push(`会话平均吐字速度：${m.tokPerSec} tok/s（按模型流式首尾分片耗时计算，含思考输出，不含首字等待与工具执行耗时）`)
  }
  return lines.join('\n')
}

export function renderImCenterModalNode(ctx: { HOME_IM_SCOPE: any; IM_HOME_STARTERS: any; IM_RESIZE_DIRS: any; aborting: boolean; activeId: string; activeRenderBlocks: any[]; activeThread: any; batchConfirmState: {
    [msgKey: string]: { decision: 'confirm' | 'cancel'; done: number; total: number } | undefined
  }; buildConfirmFailureFeedbackMessage: (input: ConfirmFailureFeedbackInput) => string; canDesktopResize: any; canDockRight: boolean; canRenameActive: boolean; canSend: any; classifyMessageUiActions: any; clearAlertAndRerun: (unitId: string) => Promise<void>; clearAllAlerts?: () => Promise<void> | void; clearingAlerts?: boolean; commitRenameIdea: () => Promise<void>; confirmBusyMap: { [token: string]: boolean }; confirmDelRef: { current: HTMLDivElement | null }; confirmDeleteId: string; confirmLocalMap: {
    [token: string]: ConfirmLocalEntry | undefined
  }; copiedTranscript: boolean; imOrigNameByRef: Map<string, string>; imSearch: any; copiedTranscriptTimerRef: any; copyPlainText: any; counts: any; createNewIdea: (successToast?: string) => Promise<void>; deleteIdea: (t: ImThreadView) => Promise<void>; deletingThreadId: string; detail: ImMessagesResp | null; diagExpanded: boolean; dismissDiagAlert: (target: { threadId: string; unitId?: string | null; sessionId?: string | null; code?: string; at?: string }) => Promise<void>; displayAttachFileName: any; dockSide?: ImDockSide | null; dockedRight: boolean; dockedUnitId: string; doneLabelOfImTool: any; draft: string; dragOver: boolean; editingTitle: boolean; enterDock?: (side?: ImDockSide, unitId?: string, preserveScopeSwitch?: boolean) => void; enterRightDock: (unitId?: string, preserveScopeSwitch?: boolean) => void; exitDockMode: (opts?: { restoreModal?: boolean }) => void; expandedConfirmDetailMap: Record<string, boolean>; expandedConfirmGroupMap: Record<string, boolean>; expandedExpiredMap: Record<string, boolean>; expandedProcKeys: Record<string, boolean>; expandedShortcutMap: Record<string, boolean>; fileInputRef: { current: HTMLInputElement | null }; filteredResult: any; filteredThreads: any; fmtAttachBytes: any; fmtShortTime: any; focusAndDockUnit: (uid: string) => void; formatConfirmActionTitle: (act: ChatUiActionView) => string; formatImTokenMetricLabel: any; formatImTokenMetricTitle: any; formatImTranscriptMarkdown: any; formatToolArgsReadable: (argsText?: string) => ReadableToolArgsResult; getAttachFileBadge: any; getIdeaStarterPrompts: any; handleAbort: () => Promise<void>; handleAttachmentPrimaryClick: (att: ImAttachmentView) => void; handleBatchConfirmUiActions: (msgKey: string, tokens: readonly string[], decision: 'confirm' | 'cancel', opts?: { autoReceipt?: boolean; titlesByToken?: Record<string, string>; priorConfirmedItems?: ReadonlyArray<{ title?: string; message?: string }> }) => Promise<void>; handleCompDragLeave: (e: { currentTarget?: HTMLElement | null; relatedTarget?: unknown }) => void; handleCompDragOver: (e: { dataTransfer?: DataTransfer | null; preventDefault?: () => void; stopPropagation?: () => void }) => void; handleCompDrop: (e: { dataTransfer?: DataTransfer | null; preventDefault?: () => void; stopPropagation?: () => void }) => void; handleConfirmUiAction: (token: string, decision: 'confirm' | 'cancel', opts?: { silentToast?: boolean; skipReload?: boolean; onConfirmedMessage?: (message: string) => void; autoReceipt?: ConfirmAutoReceiptOption }) => Promise<SerialConfirmItemOutcome>; handleModalClose: () => void; handleModelPickerChange: (next: { provider: string; model: string; effort: string }) => void; handlePaste: (e: { clipboardData?: DataTransfer | null; preventDefault?: () => void }) => void; handleSend: (overrideText?: string, sendOpts?: { ignoreStaged?: boolean; fromAutoReceipt?: boolean }) => Promise<void>; hasAnyMetric: any; hasCriticalAlert: any; imSvg: any; imgLightboxPortal: any; interacting: boolean; isCompactDock: any; isDesktop: boolean; isGlobalActive: any; isHomeDir: any; isNarrowModal: any; isPinnedActive: any; isPreviewableImageExt: any; isReviewView: boolean; isThinking: boolean; jumpToDiagAlert: () => void; libPortal?: unknown; loadingMsgs: boolean; maskDownRef: { current: boolean }; maximized: boolean; metrics: any; mobileView: 'list' | 'chat'; modalInlineStyle: Record<string, string> | undefined; modalRef: { current: HTMLDivElement | null }; modelCatalog: any; modelCatalogLoading: any; onHeaderDoubleClick: (e: { target: unknown }) => void; onHeaderPointerDown: (e: {
    pointerId: number
    pointerType?: string
    button?: number
    clientX: number
    clientY: number
    target: unknown
    currentTarget: HTMLElement
  }) => void; onHeaderPointerMove: (e: { pointerId: number; clientX: number; clientY: number }) => void; onHeaderPointerUp: (e: { pointerId: number; currentTarget: HTMLElement }) => void; onResizePointerDown: any; onResizePointerMove: (e: { pointerId: number; clientX: number; clientY: number }) => void; onResizePointerUp: (e: { pointerId: number; currentTarget: HTMLElement }) => void; openLibraryQuickPicker?: () => Promise<void>; openOriginalsQuickPicker?: () => Promise<void>; openOrLocateImAttachment: (att: { name: string; ref?: string; bytes?: number }, action: 'open' | 'locate' | 'share') => Promise<void>; openToolOutputModal: (tool: ImToolSummaryView) => void; origPortal: any; pinnedWindow: boolean; plusBtnRef: { current: HTMLButtonElement | null }; plusOpen: boolean; plusPortal: any; props: ImCenterModalProps; removeStagedFile: (fname: string) => void; saveReplyToUnitNote: (targetUnitId: string, text: string) => Promise<void>; saveTargetMsgId: string; saveTargetUnitId: any; savingNote: boolean; scopeDir: any; scopeFilter: string; scopeMenuOpen: boolean; scopeWrapRef: { current: HTMLDivElement | null }; search: string; selEffort: string; selModel: string; selProvider: string; sendActionLabel: any; sending: boolean; setActiveId: (value: (string) | ((prev: string) => string)) => void; setConfirmDeleteId: (value: (string) | ((prev: string) => string)) => void; setCopiedTranscript: (value: (boolean) | ((prev: boolean) => boolean)) => void; setDiagExpanded: (value: (boolean) | ((prev: boolean) => boolean)) => void; setDraft: (value: (string) | ((prev: string) => string)) => void; setEditingTitle: (value: (boolean) | ((prev: boolean) => boolean)) => void; setExpandedConfirmDetailMap: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setExpandedConfirmGroupMap: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setExpandedExpiredMap: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setExpandedProcKeys: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setExpandedShortcutMap: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setMobileView: (value: ('list' | 'chat') | ((prev: 'list' | 'chat') => 'list' | 'chat')) => void; setSaveTargetMsgId: (value: (string) | ((prev: string) => string)) => void; setSaveTargetUnitId: any; setScopeFilter: (value: (string) | ((prev: string) => string)) => void; setScopeMenuOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearch: (value: (string) | ((prev: string) => string)) => void; setSelEffort: (value: (string) | ((prev: string) => string)) => void; setSelModel: (value: (string) | ((prev: string) => string)) => void; setSelProvider: (value: (string) | ((prev: string) => string)) => void; setStreamError: (value: (string) | ((prev: string) => string)) => void; setTab: (value: (ImTab) | ((prev: ImTab) => ImTab)) => void; setTitleDraft: (value: (string) | ((prev: string) => string)) => void; setVisibleBlockLimit: (value: number | ((prev: number) => number)) => void; showHighContextHint: any; showStopBtn: any; showTokens: any; showTurnStep: any; showUnitMat: any; stageUploadFiles: (files: File[]) => Promise<void>; stagedBytesRef: { current: Map<string, number> }; stagedFiles: string[]; startRenameIdea: () => void; statusText: any; streamError: string; streamRef: { current: HTMLDivElement | null }; switchDockSide?: () => void; taRef: { current: HTMLTextAreaElement | null }; tab: ImTab; threads?: readonly ImThreadView[]; titleDraft: string; toggleMaximized: () => void; togglePinnedWindow: () => void; togglePlusMenu: () => void; toolOutputPortal: any; triggerUiAction: (act: ChatUiActionView) => void; uiActionLabelOf: any; uploading: boolean; visibleBlockLimit: number }): any {
  const { HOME_IM_SCOPE, IM_HOME_STARTERS, IM_RESIZE_DIRS, aborting, activeId, activeRenderBlocks, activeThread, batchConfirmState, buildConfirmFailureFeedbackMessage, canDesktopResize, canDockRight, canRenameActive, canSend, classifyMessageUiActions, clearAlertAndRerun, clearAllAlerts, clearingAlerts, commitRenameIdea, confirmBusyMap, confirmDelRef, confirmDeleteId, confirmLocalMap, copiedTranscript, imOrigNameByRef, imSearch, copiedTranscriptTimerRef, copyPlainText, counts, createNewIdea, deleteIdea, deletingThreadId, detail, diagExpanded, dismissDiagAlert, displayAttachFileName, dockSide, dockedRight, dockedUnitId, doneLabelOfImTool, draft, dragOver, editingTitle, enterDock, enterRightDock, exitDockMode, expandedConfirmDetailMap, expandedConfirmGroupMap, expandedExpiredMap, expandedProcKeys, expandedShortcutMap, fileInputRef, filteredResult, filteredThreads, fmtAttachBytes, fmtShortTime, focusAndDockUnit, formatConfirmActionTitle, formatImTokenMetricLabel, formatImTokenMetricTitle, formatImTranscriptMarkdown, formatToolArgsReadable, getAttachFileBadge, getIdeaStarterPrompts, handleAbort, handleAttachmentPrimaryClick, handleBatchConfirmUiActions, handleCompDragLeave, handleCompDragOver, handleCompDrop, handleConfirmUiAction, handleModalClose, handleModelPickerChange, handlePaste, handleSend, hasAnyMetric, hasCriticalAlert, imSvg, imgLightboxPortal, interacting, isCompactDock, isDesktop, isGlobalActive, isHomeDir, isNarrowModal, isPinnedActive, isPreviewableImageExt, isReviewView, isThinking, jumpToDiagAlert, libPortal, loadingMsgs, maskDownRef, maximized, metrics, mobileView, modalInlineStyle, modalRef, modelCatalog, modelCatalogLoading, onHeaderDoubleClick, onHeaderPointerDown, onHeaderPointerMove, onHeaderPointerUp, onResizePointerDown, onResizePointerMove, onResizePointerUp, openLibraryQuickPicker, openOriginalsQuickPicker, openOrLocateImAttachment, openToolOutputModal, origPortal, pinnedWindow, plusBtnRef, plusOpen, plusPortal, props, removeStagedFile, saveReplyToUnitNote, saveTargetMsgId, saveTargetUnitId, savingNote, scopeDir, scopeFilter, scopeMenuOpen, scopeWrapRef, search, selEffort, selModel, selProvider, sendActionLabel, sending, setActiveId, setConfirmDeleteId, setCopiedTranscript, setDiagExpanded, setDraft, setEditingTitle, setExpandedConfirmDetailMap, setExpandedConfirmGroupMap, setExpandedExpiredMap, setExpandedProcKeys, setExpandedShortcutMap, setMobileView, setSaveTargetMsgId, setSaveTargetUnitId, setScopeFilter, setScopeMenuOpen, setSearch, setStreamError, setTab, setTitleDraft, setVisibleBlockLimit, showHighContextHint, showStopBtn, showTokens, showTurnStep, showUnitMat, stageUploadFiles, stagedBytesRef, stagedFiles, startRenameIdea, statusText, streamError, streamRef, switchDockSide, taRef, tab, threads, titleDraft, toggleMaximized, togglePinnedWindow, togglePlusMenu, toolOutputPortal, triggerUiAction, uiActionLabelOf, uploading, visibleBlockLimit } = ctx
  const scopeThreads: readonly ImThreadView[] = Array.isArray(threads)
    ? threads
    : (Array.isArray(filteredThreads) ? filteredThreads : [])
  let unitAlertCount = 0
  let unitHasCriticalAlert = false
  let dismissibleAlertCount = 0
  for (const t of scopeThreads) {
    if (t?.alert == null) continue
    if (t.alert.shouldAbort !== true) dismissibleAlertCount += 1
    if (t.kind === 'unit') {
      unitAlertCount += 1
      if (t.alert.shouldAbort === true) unitHasCriticalAlert = true
    }
  }
  const activeDockSide: ImDockSide | null = dockSide !== undefined ? dockSide : (dockedRight ? 'right' : null)
  const isDockedDesktop = activeDockSide != null && isDesktop
  const dockSideCls = isDockedDesktop ? (activeDockSide === 'left' ? ' is-docked-left' : ' is-docked-right') : ''
  const doEnterDock = (side?: ImDockSide, unitId = '', preserveScopeSwitch = false): void => {
    if (typeof enterDock === 'function') enterDock(side, unitId, preserveScopeSwitch)
    else enterRightDock(unitId, preserveScopeSwitch)
  }
  const doSwitchDockSide = (): void => {
    if (typeof switchDockSide === 'function') switchDockSide()
    else doEnterDock(activeDockSide === 'left' ? 'right' : 'left', dockedUnitId, false)
  }
  return h('div', {
    className: 'sw-im-mask' + (isPinnedActive ? ' is-pinned' : '') + (isDockedDesktop ? ' is-docked' + dockSideCls : ''),
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDownRef.current = !isPinnedActive && !interacting && e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      const hit = !isPinnedActive && !interacting && maskDownRef.current && e.target === e.currentTarget
      maskDownRef.current = false
      if (hit) handleModalClose()
    },
  },
    h('div', {
      ref: modalRef,
      className: 'sw-im-modal'
        + (isDockedDesktop ? ' is-docked' + dockSideCls : '')
        + (maximized ? ' is-max' : '')
        + (interacting ? ' is-interacting' : '')
        + (isNarrowModal ? ' is-narrow' : '')
        + (isCompactDock ? ' is-compact-dock' : '')
        + (mobileView === 'chat' ? ' is-chat' : ''),
      style: modalInlineStyle,
      role: 'dialog',
      'aria-modal': !isPinnedActive,
      'aria-label': '工作台助手',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      /* 桌面/平板非最大化态缩放热区（并排停靠态按停靠侧仅保留内缘列宽分隔拖拽条：左侧用 e，右侧用 w） */
      canDesktopResize
        ? (isDockedDesktop
          ? (activeDockSide === 'left' ? (['e'] as const) : (['w'] as const))
          : IM_RESIZE_DIRS
        ).map((dir: string) => h('div', {
          key: 'rz-' + dir,
          className: 'sw-im-rz sw-im-rz-' + dir,
          'aria-hidden': 'true',
          onPointerDown: onResizePointerDown(dir),
          onPointerMove: onResizePointerMove,
          onPointerUp: onResizePointerUp,
          onPointerCancel: onResizePointerUp,
        }))
        : null,
      /* 左侧对话栏（272px，#f8fafc） */
      h('aside', { className: 'sw-im-side' },
        /* Prompt 248 + 项目下拉切换：侧栏顶部作用域标识（支持直接下拉切换首页全局或任意项目） */
        (() => {
          const fallbackProj = props.dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '当前项目'
          const curProjName = (props.projectName ?? '').trim() || fallbackProj
          const label = isHomeDir
            ? '首页 · 全局日常会话'
            : `项目 · ${curProjName}`
          const showSideWindowControls = (isCompactDock || !isDesktop) && mobileView !== 'chat'
          const renderSideWindowControls = (): unknown => {
            if (!showSideWindowControls) return null
            return h('div', { className: 'sw-im-side-ctls', role: 'group', 'aria-label': '并排与窗口控制' },
              isDockedDesktop
                ? h('button', {
                  type: 'button',
                  className: 'sw-im-side-undock',
                  title: activeDockSide === 'left' ? '切换到右侧并排' : '切换到左侧并排',
                  onClick: () => doSwitchDockSide(),
                }, activeDockSide === 'left' ? '切到右侧' : '切到左侧')
                : null,
              isDockedDesktop
                ? h('button', {
                  type: 'button',
                  className: 'sw-im-side-undock',
                  title: activeDockSide === 'left'
                    ? '退出左侧并排，恢复浮窗尺寸与全宽界面'
                    : '退出右侧并排，恢复浮窗尺寸与全宽界面',
                  onClick: () => exitDockMode({ restoreModal: true }),
                }, dockedUnitId !== '' ? '退出定位' : '退出并排')
                : null,
              h('button', {
                type: 'button',
                className: 'sw-im-winctl sw-im-winctl-desk sw-im-winctl-min',
                title: '最小化到工作台助手胶囊（保留当前会话与草稿）',
                'aria-label': '最小化',
                onClick: handleModalClose,
              }, imSvg(['M3 8h10'], 13)),
              h('button', {
                type: 'button',
                className: 'sw-im-winctl sw-im-winctl-close',
                title: '关闭（Esc）',
                'aria-label': '关闭工作台助手',
                onClick: handleModalClose,
              }, imSvg(['M3.8 3.8l8.4 8.4', 'M12.2 3.8l-8.4 8.4'], 13)),
            )
          }
          const canSwitch = typeof props.onSwitchScope === 'function'
          if (!canSwitch) {
            return h('div', { className: 'sw-im-ctxwrap' },
              h('div', {
                className: 'sw-im-ctxbar' + (isHomeDir ? ' is-home' : ' is-proj'),
                title: label,
              },
                h('span', { className: 'sw-im-ctxbar-txt' }, label),
              ),
              renderSideWindowControls(),
            )
          }
          const rawList = Array.isArray(props.projects) ? props.projects : []
          const seen = new Set<string>()
          const projList: Array<{ dir: string; name: string }> = []
          for (const item of rawList) {
            if (!item || typeof item.dir !== 'string' || item.dir === '' || seen.has(item.dir)) continue
            seen.add(item.dir)
            projList.push({ dir: item.dir, name: (item.name || '').trim() || item.dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || item.dir })
          }
          if (!isHomeDir && props.dir !== '' && !seen.has(props.dir)) {
            projList.unshift({ dir: props.dir, name: curProjName })
          }
          const q = scopeFilter.trim().toLowerCase()
          const filteredProjs = q === '' ? projList : projList.filter((item) => item.name.toLowerCase().includes(q) || item.dir.toLowerCase().includes(q))
          const pickScope = (nextDir: string, nextName?: string): void => {
            setScopeMenuOpen(false)
            setScopeFilter('')
            if (nextDir === scopeDir) return
            props.onSwitchScope?.(nextDir, nextName)
          }
          return h('div', { className: 'sw-im-ctxwrap', ref: scopeWrapRef },
            h('button', {
              type: 'button',
              className: 'sw-im-ctxbar is-switchable' + (isHomeDir ? ' is-home' : ' is-proj') + (scopeMenuOpen ? ' is-open' : ''),
              title: label + '（点击切换项目或首页会话）',
              'aria-haspopup': 'listbox',
              'aria-expanded': scopeMenuOpen,
              onClick: () => {
                setScopeMenuOpen((v) => {
                  const next = !v
                  if (next) setScopeFilter('')
                  return next
                })
              },
            },
              h('span', { className: 'sw-im-ctxbar-txt' }, label),
              h('span', { className: 'sw-im-ctxbar-caret', 'aria-hidden': 'true' },
                imSvg(['M4 6l4 4 4-4'], 12),
              ),
            ),
            renderSideWindowControls(),
            scopeMenuOpen
              ? h('div', { className: 'sw-im-ctxmenu', role: 'listbox', 'aria-label': '切换工作台项目' },
                projList.length >= 6
                  ? h('div', { className: 'sw-im-ctxsearch-wrap' },
                    h('input', {
                      type: 'text',
                      className: 'sw-im-ctxsearch',
                      placeholder: '筛选项目名称…',
                      value: scopeFilter,
                      autoFocus: true,
                      onInput: (e: { target: { value: string } }) => setScopeFilter(e.target.value),
                    }),
                  )
                  : null,
                h('div', { className: 'sw-im-ctxlist' },
                  q === '' || '首页全局日常会话'.includes(q)
                    ? h('button', {
                      type: 'button',
                      role: 'option',
                      'aria-selected': isHomeDir,
                      className: 'sw-im-ctxopt is-home' + (isHomeDir ? ' on' : ''),
                      onClick: () => pickScope(HOME_IM_SCOPE),
                    },
                      h('span', { className: 'sw-im-ctxopt-name' }, '首页 · 全局日常会话'),
                      isHomeDir ? h('span', { className: 'sw-im-ctxopt-chk', 'aria-hidden': 'true' }, '✓') : null,
                    )
                    : null,
                  projList.length > 0
                    ? h('div', { className: 'sw-im-ctxsep' }, `项目（${filteredProjs.length}）`)
                    : null,
                  filteredProjs.length === 0 && projList.length > 0
                    ? h('div', { className: 'sw-im-ctxempty' }, '无匹配项目')
                    : filteredProjs.map((proj) => {
                      const active = !isHomeDir && proj.dir === scopeDir
                      return h('button', {
                        key: proj.dir,
                        type: 'button',
                        role: 'option',
                        'aria-selected': active,
                        className: 'sw-im-ctxopt is-proj' + (active ? ' on' : ''),
                        title: proj.name,
                        onClick: () => pickScope(proj.dir, proj.name),
                      },
                        h('span', { className: 'sw-im-ctxopt-name' }, proj.name),
                        active ? h('span', { className: 'sw-im-ctxopt-chk', 'aria-hidden': 'true' }, '✓') : null,
                      )
                    }),
                ),
              )
              : null,
          )
        })(),
        h('div', { className: 'sw-im-side-top' },
          h('div', { className: 'sw-im-search-wrap' },
            h('span', { className: 'sw-im-search-ico' },
              imSvg(['M7.2 12a4.8 4.8 0 1 1 0-9.6 4.8 4.8 0 0 1 0 9.6z', 'M13.5 13.5l-2.9-2.9'], 13),
            ),
            h('input', {
              className: 'sw-im-search' + (search !== '' ? ' has-val' : ''),
              value: search,
              placeholder: isHomeDir ? '搜索会话标题或聊天内容…' : '搜索标题或历史消息内容…',
              'aria-label': isHomeDir ? '搜索日常会话标题或聊天内容' : '搜索当前分类会话标题或消息内容',
              onInput: (e: { target: { value: string } }) => setSearch(e.target.value),
              onKeyDown: (e: { key: string; stopPropagation(): void }) => {
                if (e.key === 'Escape' && search !== '') {
                  e.stopPropagation()
                  setSearch('')
                }
              },
            }),
            search !== ''
              ? h('button', {
                type: 'button',
                className: 'sw-im-search-clr',
                title: '清空搜索',
                'aria-label': '清空搜索',
                onClick: () => setSearch(''),
              }, '×')
              : null,
          ),
          h('button', {
            type: 'button',
            className: 'sw-im-newbtn',
            title: '新建日常会话',
            'aria-label': '新建日常会话',
            onClick: () => { void createNewIdea() },
          }, '+'),
        ),
        h('div', { className: 'sw-im-seg-wrap' },
          h('div', {
            className: 'sw-im-seg' + (isHomeDir ? ' is-two' : ''),
            role: 'tablist',
            'aria-label': '会话分类',
          },
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': tab === 'idea',
              className: tab === 'idea' ? 'on' : '',
              onClick: () => setTab('idea'),
            }, '日常会话'),
            !isHomeDir
              ? h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': tab === 'unit',
                className: tab === 'unit' ? 'on' : '',
                onClick: () => setTab('unit'),
              },
                '节点会话',
                unitAlertCount > 0
                  ? h('span', {
                    className: 'sw-im-seg-cnt ' + (unitHasCriticalAlert ? 'is-alert' : 'is-warn'),
                    title: unitHasCriticalAlert
                      ? `${unitAlertCount} 个节点有异常提示（含哨兵止损）`
                      : `${unitAlertCount} 个节点有异常提示`,
                  }, String(unitAlertCount))
                  : null,
              )
              : null,
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': tab === 'running',
              className: tab === 'running' ? 'on' : '',
              onClick: () => setTab('running'),
            },
              '运行中',
              counts.running > 0
                ? h('span', { className: 'sw-im-seg-cnt' + (hasCriticalAlert ? ' is-alert' : '') }, String(counts.running))
                : null,
            ),
          ),
        ),
        dismissibleAlertCount > 0 && typeof clearAllAlerts === 'function'
          ? h('div', { className: 'sw-im-alert-strip', role: 'status', 'aria-live': 'polite' },
            h('span', { className: 'sw-im-alert-strip-txt' }, `${dismissibleAlertCount} 项异常提示`),
            h('button', {
              type: 'button',
              className: 'sw-im-alert-strip-btn',
              disabled: clearingAlerts === true,
              title: '清除当前全部非阻断异常提示（高危哨兵止损将保留）',
              onClick: () => { void clearAllAlerts() },
            }, clearingAlerts === true ? '清除中…' : '全部清除'),
          )
          : null,
        h('div', { className: 'sw-im-list', role: 'listbox', 'aria-label': '会话列表' },
          filteredThreads.length === 0
            ? h('div', { className: 'sw-im-empty' },
              tab === 'idea' && search.trim() === ''
                ? [
                  h('span', { key: 't' }, '暂无日常会话'),
                  h('button', {
                    key: 'b',
                    type: 'button',
                    className: 'sw-im-empty-btn',
                    onClick: () => { void createNewIdea() },
                  }, '+ 新建日常会话'),
                ]
                : filteredResult.otherUnitHits > 0
                  ? [
                    h('span', { key: 't' }, '当前分类无匹配结果'),
                    h('button', {
                      key: 'sw-u',
                      type: 'button',
                      className: 'sw-im-empty-btn',
                      onClick: () => setTab('unit'),
                    }, `节点会话中有 ${filteredResult.otherUnitHits} 条匹配，点击切换查看`),
                  ]
                  : filteredResult.otherIdeaHits > 0
                    ? [
                      h('span', { key: 't' }, '当前分类无匹配结果'),
                      h('button', {
                        key: 'sw-i',
                        type: 'button',
                        className: 'sw-im-empty-btn',
                        onClick: () => setTab('idea'),
                      }, `日常会话中有 ${filteredResult.otherIdeaHits} 条匹配，点击切换查看`),
                    ]
                    : (tab === 'running'
                      ? (isHomeDir ? '当前没有运行中的日常会话' : '当前没有运行中或告警会话')
                      : (tab === 'unit'
                        ? (search.trim() === '' ? '暂无节点会话（派工生成或从工作台节点打开会话后显示）' : '暂无匹配节点会话')
                        : (imSearch.remoteSearching ? '正在检索历史会话内容…' : '暂无匹配会话'))),
            )
            : filteredThreads.map((t) => {
              if (t.kind === 'idea' && confirmDeleteId === t.id) {
                const isDeleting = deletingThreadId === t.id
                return h('div', {
                  key: t.id,
                  ref: confirmDelRef,
                  role: 'alertdialog',
                  'aria-label': '确认删除此对话',
                  className: 'sw-im-item is-confirm-del',
                  onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                },
                  h('span', { className: 'sw-im-delconf-txt' }, '删除此对话？'),
                  h('div', { className: 'sw-im-delconf-acts' },
                    h('button', {
                      type: 'button',
                      className: 'sw-im-delconf-cancel',
                      disabled: isDeleting,
                      onClick: (e: { stopPropagation(): void }) => {
                        e.stopPropagation()
                        setConfirmDeleteId('')
                      },
                    }, '取消'),
                    h('button', {
                      type: 'button',
                      className: 'sw-im-delconf-ok',
                      disabled: isDeleting,
                      onClick: (e: { stopPropagation(): void }) => {
                        e.stopPropagation()
                        void deleteIdea(t)
                      },
                    }, isDeleting ? '删除中…' : '确认删除'),
                  ),
                )
              }
              const isSelected = activeId === t.id || (t.unitId != null && activeId === 'review:' + t.unitId)
              const dotCls = t.alert != null && t.alert.shouldAbort === true
                ? 'is-alert'
                : (t.status === 'doing' || t.status === 'review')
                  ? 'is-run'
                  : (t.notesCount > 0 || t.lastPreview !== '')
                    ? 'is-unread'
                    : 'is-idle'
              const remoteHit = search.trim() !== '' ? imSearch.remoteSearchHits[t.id] : undefined
              const subText = remoteHit != null && remoteHit.snippet !== ''
                ? remoteHit.snippet
                : (t.alert != null && t.alert.shouldAbort === true
                  ? t.alert.summary
                  : (t.livePhase !== ''
                    ? t.livePhase
                    : (t.lastPreview !== ''
                      ? t.lastPreview
                      : (t.kind === 'idea' ? '点击开始日常会话' : (t.status === 'pending' ? '待生成 · 可提前补充要求' : '点击查看会话')))))
              const qTrim = search.trim()
              const renderHighlightedLine = (line: string): unknown => {
                if (qTrim === '') return line
                return splitImHighlightSegments(line, qTrim).map((seg, si) => (
                  seg.hit ? h('mark', { key: si, className: 'sw-im-side-hl' }, seg.text) : seg.text
                ))
              }
              return h('div', {
                key: t.id,
                role: 'option',
                tabIndex: 0,
                'aria-selected': isSelected,
                className: 'sw-im-item' + (isSelected ? ' on' : ''),
                onClick: () => {
                  setConfirmDeleteId('')
                  imSearch.openThreadFromSearch(t.id)
                  setStreamError('')
                  setMobileView('chat')
                },
                onKeyDown: (e: { key: string; preventDefault(): void }) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setConfirmDeleteId('')
                    imSearch.openThreadFromSearch(t.id)
                    setStreamError('')
                    setMobileView('chat')
                  }
                },
              },
                h('span', { className: 'sw-im-dot ' + dotCls, 'aria-hidden': 'true' }),
                h('div', { className: 'sw-im-item-body' },
                  h('div', { className: 'sw-im-item-r1' },
                    h('span', { className: 'sw-im-item-t', title: t.title }, renderHighlightedLine(t.title)),
                    remoteHit != null && remoteHit.hitCount > 0
                      ? h('span', { className: 'sw-im-hitbadge', title: `共匹配 ${remoteHit.hitCount} 处` }, `${remoteHit.hitCount} 处`)
                      : (t.updatedAt !== '' ? h('span', { className: 'sw-im-item-time' }, fmtShortTime(t.updatedAt)) : null),
                  ),
                  h('div', { className: 'sw-im-item-sub' + (t.alert?.shouldAbort === true && remoteHit == null ? ' is-alert' : ''), title: subText },
                    tab === 'running' && !isHomeDir
                      ? h('span', { className: 'sw-im-kindtag' }, t.kind === 'idea' ? '日常' : '节点')
                      : null,
                    renderHighlightedLine(subText),
                  ),
                ),
                t.kind === 'idea'
                  ? h('button', {
                    type: 'button',
                    className: 'sw-im-item-del',
                    title: '删除这条日常会话',
                    'aria-label': '删除这条日常会话',
                    onClick: (e: { stopPropagation(): void }) => {
                      e.stopPropagation()
                      setConfirmDeleteId(t.id)
                    },
                  }, '×')
                  : null,
              )
            }),
        ),
      ),

      /* 右侧聊天区（纯白 #fff） */
      h('section', { className: 'sw-im-main' },
        /* 超精简 40px 顶栏（桌面空白区支持拖拽移动，双击切换放大/还原） */
        h('header', {
          className: 'sw-im-hd',
          onPointerDown: onHeaderPointerDown,
          onPointerMove: onHeaderPointerMove,
          onPointerUp: onHeaderPointerUp,
          onPointerCancel: onHeaderPointerUp,
          onDoubleClick: onHeaderDoubleClick,
        },
          h('button', {
            type: 'button',
            className: 'sw-im-back',
            onClick: () => setMobileView('list'),
          }, '‹ 返回'),
          editingTitle && canRenameActive
            ? h('input', {
              className: 'sw-im-hd-edit',
              value: titleDraft,
              autoFocus: true,
              maxLength: 120,
              'aria-label': '重命名日常会话标题',
              onInput: (e: { target: { value: string } }) => setTitleDraft(e.target.value),
              onBlur: () => { void commitRenameIdea() },
              onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  void commitRenameIdea()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setEditingTitle(false)
                }
              },
            })
            : [
              h('span', {
                key: 'hd-t',
                className: 'sw-im-hd-t' + (canRenameActive ? ' is-editable' : ''),
                title: canRenameActive ? `${detail?.title || activeThread?.title || '工作台助手'}（双击重命名）` : (detail?.title ?? activeThread?.title ?? ''),
                onDoubleClick: canRenameActive
                  ? (e: { stopPropagation(): void }) => { e.stopPropagation(); startRenameIdea() }
                  : undefined,
              }, detail?.title ?? activeThread?.title ?? '工作台助手'),
              canRenameActive
                ? h('button', {
                  key: 'hd-ren',
                  type: 'button',
                  className: 'sw-im-hd-renbtn',
                  title: '重命名主题',
                  'aria-label': '重命名主题',
                  onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); startRenameIdea() },
                }, imSvg(['M11.3 2.7l2 2-7.8 7.8-2.6.6.6-2.6 7.8-7.8z'], 12))
                : null,
            ],
          statusText.text !== ''
            ? (statusText.clickable === true
              ? h('button', {
                type: 'button',
                className: 'sw-im-hd-st is-btn ' + statusText.cls,
                title: statusText.title || '点击定位并展开异常诊断详情',
                onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
                onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); jumpToDiagAlert() },
              }, statusText.text)
              : h('span', { className: 'sw-im-hd-st ' + statusText.cls }, statusText.text))
            : null,
          h('span', { className: 'sw-im-hd-grow' }),
          !isHomeDir && (detail?.kind === 'unit' || detail?.kind === 'review') && detail.unitId != null && (detail.reviewSessionId != null && detail.reviewSessionId !== '')
            ? h('div', { className: 'sw-im-mode-sw', role: 'group', 'aria-label': '切换写作与审查会话' },
              h('button', {
                type: 'button',
                className: detail.kind === 'unit' ? 'on' : '',
                onClick: () => setActiveId('unit:' + detail.unitId!),
              }, '写作'),
              h('button', {
                type: 'button',
                className: detail.kind === 'review' ? 'on' : '',
                onClick: () => setActiveId('review:' + detail.unitId!),
              }, '审查'),
            )
            : null,
          (() => {
            const items: unknown[] = []
            const isUnitThread = !isHomeDir && (detail?.kind === 'unit' || detail?.kind === 'review') && detail.unitId != null
            const curUnitId = isUnitThread ? detail.unitId! : ''
            if (isUnitThread) {
              if (isDockedDesktop) {
                const isSameUnit = curUnitId === dockedUnitId || (dockedUnitId === '' && curUnitId === props.selectedUnitId)
                if (!isSameUnit) {
                  items.push(h('button', {
                    key: 'dock-switch',
                    type: 'button',
                    className: 'sw-im-hd-link',
                    title: '切换工作台主界面到当前章节正文',
                    onClick: () => focusAndDockUnit(curUnitId),
                  }, '定位此节'))
                }
                items.push(h('button', {
                  key: 'dock-flip',
                  type: 'button',
                  className: 'sw-im-hd-link',
                  title: activeDockSide === 'left'
                    ? '将工作台助手切换到右侧并排'
                    : '将工作台助手切换到左侧并排',
                  onClick: () => doSwitchDockSide(),
                }, activeDockSide === 'left' ? '切到右侧' : '切到左侧'))
                items.push(h('button', {
                  key: 'dock-exit',
                  type: 'button',
                  className: 'sw-im-hd-link is-active',
                  'aria-pressed': true,
                  title: '退出并排对照，恢复浮窗原尺寸与工作台原布局',
                  onClick: () => exitDockMode({ restoreModal: true }),
                }, '退出定位'))
              } else {
                items.push(h('button', {
                  key: 'dock-enter',
                  type: 'button',
                  className: 'sw-im-hd-link',
                  title: '定位工作台主界面至本节正文，并在桌面端自动开启并排对照',
                  onClick: () => focusAndDockUnit(curUnitId),
                }, '定位节点'))
              }
            } else if (isDockedDesktop || canDockRight) {
              if (isDockedDesktop) {
                items.push(h('button', {
                  key: 'dock-flip-generic',
                  type: 'button',
                  className: 'sw-im-hd-link',
                  title: activeDockSide === 'left'
                    ? '将工作台助手切换到右侧并排'
                    : '将工作台助手切换到左侧并排',
                  onClick: () => doSwitchDockSide(),
                }, activeDockSide === 'left' ? '切到右侧' : '切到左侧'))
                items.push(h('button', {
                  key: 'dock-exit-generic',
                  type: 'button',
                  className: 'sw-im-hd-link is-active',
                  'aria-pressed': true,
                  title: activeDockSide === 'left'
                    ? '退出左侧并排，恢复浮窗尺寸与全宽界面'
                    : '退出右侧并排，恢复浮窗尺寸与全宽界面',
                  onClick: () => exitDockMode({ restoreModal: true }),
                }, dockedUnitId !== '' ? '退出定位' : '退出并排'))
              } else {
                items.push(h('button', {
                  key: 'dock-enter-left',
                  type: 'button',
                  className: 'sw-im-hd-link',
                  title: '将工作台助手贴靠在左侧，右侧可并排操作封面管理、节点管理、格式管理或方案页面',
                  onClick: () => doEnterDock('left', '', false),
                }, '左侧并排'))
                items.push(h('button', {
                  key: 'dock-enter-generic',
                  type: 'button',
                  className: 'sw-im-hd-link',
                  title: '将工作台助手贴靠在右侧，左侧可并排操作封面管理、节点管理、格式管理或方案页面',
                  onClick: () => doEnterDock('right', '', false),
                }, '右侧并排'))
              }
            }
            const canSearchChat = detail != null && detail.messages.length > 0
            if (canSearchChat || imSearch.chatSearchOpen) {
              items.push(h('button', {
                key: 'hd-find-chat',
                type: 'button',
                className: 'sw-im-hd-link sw-im-hd-find' + (imSearch.chatSearchOpen ? ' is-active' : ''),
                'aria-pressed': imSearch.chatSearchOpen,
                title: imSearch.chatSearchOpen ? '收起会话内查找（Esc）' : '查找当前会话内容（Ctrl+F）',
                'aria-label': '查找当前会话内容',
                onDoubleClick: (e: { stopPropagation(): void }) => { e.stopPropagation() },
                onClick: (e: { stopPropagation(): void }) => {
                  e.stopPropagation()
                  imSearch.toggleChatSearch()
                },
              },
                imSvg(['M7.2 12a4.8 4.8 0 1 1 0-9.6 4.8 4.8 0 0 1 0 9.6z', 'M13.5 13.5l-2.9-2.9'], 12),
                h('span', { className: 'sw-im-hd-copy-lbl' }, '查找'),
              ))
            }
            const canCopyTranscript = detail != null && (
              detail.messages.length > 0
              || streamError !== ''
              || (detail.liveProgress?.recentTools?.length ?? 0) > 0
            )
            if (canCopyTranscript) {
              items.push(h('button', {
                key: 'hd-copy-transcript',
                type: 'button',
                className: 'sw-im-hd-link sw-im-hd-copy' + (copiedTranscript ? ' is-copied' : ''),
                title: copiedTranscript ? '已复制完整会话记录' : '复制整段会话记录（Markdown）',
                'aria-label': '复制整段会话记录',
                onDoubleClick: (e: { stopPropagation(): void }) => { e.stopPropagation() },
                onClick: (e: { stopPropagation(): void }) => {
                  e.stopPropagation()
                  const runningNow = sending || detail.status === 'doing' || detail.status === 'review'
                  const md = formatImTranscriptMarkdown({
                    title: detail.title || activeThread?.title || '工作台助手',
                    kind: detail.kind,
                    status: detail.status,
                    model: detail.model ?? activeThread?.model ?? selModel,
                    reasoningEffort: detail.reasoningEffort ?? selEffort,
                    messages: detail.messages,
                    metrics: detail.metrics,
                    livePhase: detail.livePhase,
                    liveProgress: detail.liveProgress,
                    diagnosis: detail.diagCard,
                    streamError: streamError || detail.lastError || '',
                    isRunning: runningNow,
                  })
                  if (md === '') return
                  const visibleCount = activeRenderBlocks.length
                  const count = visibleCount > 0 ? visibleCount : detail.messages.length
                  void copyPlainText(md).then((ok) => {
                    if (!ok) {
                      props.toast('复制失败')
                      return
                    }
                    props.toast(`已复制完整会话记录（共 ${count} 条）`)
                    setCopiedTranscript(true)
                    if (copiedTranscriptTimerRef.current != null) clearTimeout(copiedTranscriptTimerRef.current)
                    copiedTranscriptTimerRef.current = setTimeout(() => {
                      copiedTranscriptTimerRef.current = null
                      setCopiedTranscript(false)
                    }, 1600)
                  })
                },
              },
                copiedTranscript
                  ? h('span', { className: 'sw-im-hd-copy-chk', 'aria-hidden': 'true' }, '✓')
                  : imSvg([
                    'M5.5 5.5h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z',
                    'M3.5 10.5h-1a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v1',
                  ], 12),
                h('span', { className: 'sw-im-hd-copy-lbl' }, copiedTranscript ? '已复制' : '复制记录'),
              ))
            }
            if (items.length === 0) return null
            items.push(h('span', { key: 'dock-sep', className: 'sw-im-hd-sep', 'aria-hidden': 'true' }))
            return items
          })(),
          /* Prompt 185：微信桌面端同款 4 键无字线性窗口控制（置顶 / 最小化 / 最大化 / 关闭） */
          h('div', { className: 'sw-im-winctls', role: 'group', 'aria-label': '窗口控制' },
            h('button', {
              type: 'button',
              className: 'sw-im-winctl sw-im-winctl-desk sw-im-winctl-pin' + (pinnedWindow ? ' is-on' : ''),
              title: pinnedWindow ? '取消置顶（恢复普通弹窗）' : '置顶浮窗（悬浮上方，可直接操作底层正文与目录树）',
              'aria-label': pinnedWindow ? '取消置顶' : '置顶浮窗',
              'aria-pressed': pinnedWindow,
              onClick: togglePinnedWindow,
            }, imSvg(['M9.5 2.2L13.8 6.5', 'M10.4 3.1L6.6 6.9', 'M12.9 5.6L9.1 9.4', 'M5.2 6.6L9.4 10.8', 'M7.3 8.7L2.5 13.5'], 13)),
            h('button', {
              type: 'button',
              className: 'sw-im-winctl sw-im-winctl-desk sw-im-winctl-min',
              title: '最小化到工作台助手胶囊（保留当前会话与草稿）',
              'aria-label': '最小化',
              onClick: handleModalClose,
            }, imSvg(['M3 8h10'], 13)),
            h('button', {
              type: 'button',
              className: 'sw-im-winctl sw-im-winctl-desk sw-im-winctl-max',
              title: maximized ? '还原窗口尺寸' : '最大化窗口',
              'aria-label': maximized ? '还原窗口' : '最大化窗口',
              onClick: toggleMaximized,
            }, maximized
              ? imSvg(['M5.2 5.2h7.6v7.6H5.2z', 'M3.2 10.8V3.2h7.6'], 13)
              : imSvg(['M3.2 3.2h9.6v9.6H3.2z'], 13)),
            h('button', {
              type: 'button',
              className: 'sw-im-winctl sw-im-winctl-close',
              title: '关闭（Esc）',
              'aria-label': '关闭工作台助手',
              onClick: handleModalClose,
            }, imSvg(['M3.8 3.8l8.4 8.4', 'M12.2 3.8l-8.4 8.4'], 13)),
          ),
        ),

        imSearch.chatSearchOpen
          ? h('div', { className: 'sw-im-findbar', role: 'search', 'aria-label': '当前会话内查找' },
            h('span', { className: 'sw-im-find-ico', 'aria-hidden': 'true' },
              imSvg(['M7.2 12a4.8 4.8 0 1 1 0-9.6 4.8 4.8 0 0 1 0 9.6z', 'M13.5 13.5l-2.9-2.9'], 13),
            ),
            h('input', {
              ref: imSearch.chatSearchInputRef,
              className: 'sw-im-find-in',
              value: imSearch.chatSearchQ,
              placeholder: '在当前对话中查找（Enter 下一处，Shift+Enter 上一处）…',
              'aria-label': '在当前对话中查找',
              onInput: (e: { target: { value: string } }) => imSearch.onChangeChatSearchQ(e.target.value),
              onKeyDown: (e: { key: string; shiftKey?: boolean; preventDefault(): void; stopPropagation(): void }) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  imSearch.stepChatSearch(e.shiftKey ? -1 : 1)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  imSearch.closeChatSearch()
                }
              },
            }),
            imSearch.chatSearchQ.trim() !== ''
              ? h('span', { className: 'sw-im-find-cnt' + (imSearch.totalChatMatches === 0 ? ' is-zero' : '') },
                imSearch.totalChatMatches > 0
                  ? `${imSearch.safeChatMatchIdx + 1} / ${imSearch.totalChatMatches}`
                  : '无匹配',
              )
              : null,
            h('button', {
              type: 'button',
              className: 'sw-im-find-nav',
              disabled: imSearch.totalChatMatches <= 0,
              title: '上一处（Shift+Enter）',
              'aria-label': '上一处匹配',
              onClick: () => imSearch.stepChatSearch(-1),
            }, '↑'),
            h('button', {
              type: 'button',
              className: 'sw-im-find-nav',
              disabled: imSearch.totalChatMatches <= 0,
              title: '下一处（Enter）',
              'aria-label': '下一处匹配',
              onClick: () => imSearch.stepChatSearch(1),
            }, '↓'),
            h('button', {
              type: 'button',
              className: 'sw-im-find-x',
              title: '关闭查找（Esc）',
              'aria-label': '关闭会话内查找',
              onClick: () => imSearch.closeChatSearch(),
            }, '×'),
          )
          : null,

        /* 纯净消息流（零顶部多余横条、零中插横幅） */
        h('div', { className: 'sw-im-stream', ref: streamRef },
          loadingMsgs && detail == null
            ? h('div', { className: 'sw-im-stream-empty' }, '正在加载会话…')
            : detail == null
              ? (() => {
                const useHomeStarters = isHomeDir || isGlobalActive
                const starters = useHomeStarters ? IM_HOME_STARTERS : getIdeaStarterPrompts(props.nodes)
                return [
                  h('div', { key: 'blank-welcome', className: 'sw-im-stream-empty' },
                    h('div', { key: 'hint' }, useHomeStarters
                      ? '你好，我是工作台助手。可以直接用大白话让我帮你新建项目、查全项目进度，或管理节点、封面、格式与配套材料库。'
                      : '可随时与 AI 讨论方案、梳理要点或核对进度，直接发送即可自动新建日常会话。'),
                    h('div', { key: 'starters', className: 'sw-im-starters', role: 'group', 'aria-label': '快速开始提问' },
                      ...starters.map((promptText, idx) => h('button', {
                        key: 'st-' + String(idx),
                        type: 'button',
                        className: 'sw-im-starter',
                        disabled: sending,
                        onClick: () => { void handleSend(promptText) },
                      }, promptText)),
                    ),
                  ),
                  streamError !== ''
                    ? renderImErrorCard(streamError, {
                      key: 'im-err-empty',
                      canNewSession: true,
                      onNewSession: () => { void createNewIdea('已新建干净会话') },
                      model: selModel || undefined,
                    })
                    : null,
                ]
              })()
              : detail.messages.length === 0 && detail.diagCard == null && detail.status !== 'doing' && detail.status !== 'review' && ((detail.lastError ?? '') === '' && streamError === '')
                ? h('div', { className: 'sw-im-stream-empty' },
                  detail.kind === 'review'
                    ? '暂无 AI 审查对话记录'
                    : detail.mode === 'pending'
                      ? '本节尚未生成。可在此提前补充要求或关联附件，开工时自动带入。'
                      : detail.kind === 'unit' && String(detail.sessionId ?? '').trim() !== ''
                        ? '本机暂无该节点的历史会话记录（可能由其他设备生成），可直接输入消息继续追问或修订'
                        : detail.kind === 'idea'
                        ? [
                          h('div', { key: 'hint' }, isHomeDir || isGlobalActive
                            ? '你好，我是工作台助手。可以直接用大白话让我帮你新建项目、查全项目进度，或管理节点、封面、格式与配套材料库。'
                            : '可随时与 AI 讨论方案、梳理要点或核对进度，有用结论可一键存入节点补充。'),
                          h('div', { key: 'starters', className: 'sw-im-starters', role: 'group', 'aria-label': '快速开始提问' },
                            ...(isHomeDir || isGlobalActive ? IM_HOME_STARTERS : getIdeaStarterPrompts(props.nodes)).map((promptText, idx) => h('button', {
                              key: 'st-' + String(idx),
                              type: 'button',
                              className: 'sw-im-starter',
                              disabled: sending,
                              onClick: () => { void handleSend(promptText) },
                            }, promptText)),
                          ),
                        ]
                        : '暂无消息记录',
                )
                : (() => {
                    const isStreamRunning = detail.status === 'doing' || detail.status === 'review'
                    let activeTailBlockIdx = -1
                    let activeTailBlock: (typeof activeRenderBlocks)[number] | null = null
                    let activeTailProc: ImProcessGroupView | null = null
                    if (isStreamRunning) {
                      for (let idx = activeRenderBlocks.length - 1; idx >= 0; idx -= 1) {
                        const blk = activeRenderBlocks[idx]
                        if (blk == null) continue
                        if (blk.kind === 'user') break
                        if (blk.process != null) {
                          activeTailBlockIdx = idx
                          activeTailBlock = blk
                          activeTailProc = blk.process
                          break
                        }
                      }
                    }
                    const livePhaseText = detail.livePhase != null && detail.livePhase !== ''
                      ? detail.livePhase
                      : (detail.status === 'review' ? '正在执行 AI 审查…' : '正在思考…')
                    const candidateMergeLiveTail = isStreamRunning
                      && activeTailProc != null
                      && activeTailBlock != null
                      && activeTailBlockIdx === activeRenderBlocks.length - 1
                      && activeTailBlock.kind === 'process_only'
                      && detail.diagCard == null
                    let mergedLiveIntoTailProc = false

                    const searchFiltering = imSearch.chatSearchOpen && String(imSearch.chatSearchQ ?? '').trim() !== ''
                    const totalBlockCount = activeRenderBlocks.length
                    const hiddenBlockCount = !searchFiltering && totalBlockCount > visibleBlockLimit
                      ? totalBlockCount - visibleBlockLimit
                      : 0
                    const renderedBlocks = hiddenBlockCount > 0
                      ? activeRenderBlocks.slice(hiddenBlockCount)
                      : activeRenderBlocks
                    const prefix: unknown[] = []
                    if (hiddenBlockCount > 0) {
                      prefix.push(
                        h('div', { key: 'im-earlier-bar', className: 'sw-im-earlier-bar' },
                          h('button', {
                            type: 'button',
                            className: 'sw-im-earlier-btn',
                            onClick: () => setVisibleBlockLimit((n) => n + 24),
                          }, `展开更早的 ${hiddenBlockCount} 条对话记录`),
                          hiddenBlockCount > 24
                            ? h('button', {
                              type: 'button',
                              className: 'sw-im-earlier-all',
                              onClick: () => setVisibleBlockLimit(totalBlockCount),
                            }, '展开全部')
                            : null,
                        ),
                      )
                    }
                    const isReceiptBlockHidden = (idx: number): boolean => {
                      const blk = renderedBlocks[idx]
                      if (blk == null || blk.kind !== 'user') return false
                      const bk = imRenderBlockKey(blk)
                      if ((imSearch.blockHitCounts[bk] ?? 0) > 0) return false
                      const hasAtt = Array.isArray(blk.msg.attachments) && blk.msg.attachments.length > 0
                      if (hasAtt || !isConfirmReceiptUserText(blk.msg.text)) return false
                      const prevBlk = idx > 0 ? renderedBlocks[idx - 1] : null
                      if (prevBlk == null || prevBlk.kind === 'user') return false
                      const prevActs = prevBlk.kind === 'assistant' ? prevBlk.msg.uiActions : prevBlk.uiActions
                      if (!Array.isArray(prevActs) || prevActs.length === 0) return false
                      return prevActs.some((a) => {
                        if (a.kind !== 'confirm_action') return false
                        const tok = typeof a.confirmToken === 'string' ? a.confirmToken.trim() : ''
                        const st = (tok !== '' ? confirmLocalMap[tok]?.status : undefined) ?? a.confirmStatus ?? 'pending'
                        return st !== 'pending'
                      })
                    }
                    const isAckBlockHidden = (idx: number): boolean => {
                      const blk = renderedBlocks[idx]
                      if (blk == null || blk.kind !== 'assistant') return false
                      const bk = imRenderBlockKey(blk)
                      if ((imSearch.blockHitCounts[bk] ?? 0) > 0) return false
                      return isPurePostReceiptAckBlock(renderedBlocks, idx, confirmLocalMap)
                    }
                    let lastVisibleBlockIdx = -1
                    for (let i = renderedBlocks.length - 1; i >= 0; i -= 1) {
                      if (!isReceiptBlockHidden(i) && !isAckBlockHidden(i)) {
                        lastVisibleBlockIdx = i
                        break
                      }
                    }
                    const hasProjectDeliverables = Array.isArray(props.nodes) && props.nodes.some(
                      (n) => n.deliverable === true && n.status !== 'canceled',
                    )
                    const blockNodes = renderedBlocks.map((block, blockIdx) => {
                    const isLatestAssistantMsg = (block.kind === 'assistant' || block.kind === 'process_only')
                      && blockIdx === renderedBlocks.length - 1
                    const isLastVisibleAssistantBlock = (block.kind === 'assistant' || block.kind === 'process_only')
                      && blockIdx === lastVisibleBlockIdx
                      && (block.kind !== 'assistant' || block.msg.id !== 'im-streaming-live')
                    const bKey = imRenderBlockKey(block)
                    const isBlockHit = (imSearch.blockHitCounts[bKey] ?? 0) > 0
                    const isBlockActive = isBlockHit && imSearch.activeBlockKey === bKey
                    const searchHitCls = isBlockActive ? ' is-search-active' : (isBlockHit ? ' is-search-hit' : '')
                    if (block.kind === 'user') {
                      const m = block.msg
                      const hasAttachments = Array.isArray(m.attachments) && m.attachments.length > 0
                      if (!hasAttachments && isConfirmReceiptUserText(m.text)) {
                        if (isReceiptBlockHidden(blockIdx)) {
                          return null
                        }
                        return h('div', {
                          key: m.id,
                          'data-im-block-key': bKey,
                          className: 'sw-im-sys-receipt' + searchHitCls,
                          title: m.text,
                        }, '✓ 已确认执行落盘')
                      }
                      return h('div', { key: m.id, 'data-im-block-key': bKey, className: 'sw-im-msg is-user' + searchHitCls },
                        h('div', { className: 'sw-im-ububble' },
                          m.text !== '' ? h('div', null, m.text) : null,
                          Array.isArray(m.attachments) && m.attachments.length > 0
                            ? h('div', { className: 'sw-im-ufiles' },
                              ...m.attachments.map((a, idx) => {
                                const displayName = displayAttachFileName(a.name) || a.name
                                const badge = getAttachFileBadge(displayName)
                                const isImg = isPreviewableImageExt(displayName)
                                const isMissing = a.exists === false
                                const sizeStr = fmtAttachBytes(a.bytes)
                                const metaText = isMissing
                                  ? '原文件已不在目录'
                                  : isImg
                                    ? (sizeStr !== '' ? `${sizeStr} · 点击预览` : '点击预览')
                                    : (sizeStr !== '' ? `${sizeStr} · 点击打开` : '点击打开')
                                const cardTitle = `${displayName}${sizeStr !== '' ? `（${sizeStr}）` : ''} · ${metaText}`
                                return h('div', {
                                  key: (a.ref ?? a.name) + '-' + String(idx),
                                  className: 'sw-im-ufile' + (isMissing ? ' is-missing' : ''),
                                  title: cardTitle,
                                },
                                  h('button', {
                                    type: 'button',
                                    className: 'sw-im-ufile-main',
                                    disabled: isMissing,
                                    title: cardTitle,
                                    onClick: () => handleAttachmentPrimaryClick(a),
                                  },
                                    h('span', { className: 'sw-im-fbadge ' + badge.cls, 'aria-hidden': 'true' }, badge.label),
                                    h('span', { className: 'sw-im-ufile-info' },
                                      h('span', { className: 'sw-im-ufile-name' }, displayName),
                                      h('span', { className: 'sw-im-ufile-meta' }, metaText),
                                    ),
                                  ),
                                  !isMissing
                                    ? (() => {
                                      const shareEnv = isMobileOrTabletShareEnv()
                                      return h('button', {
                                        type: 'button',
                                        className: 'sw-im-ufile-loc',
                                        title: shareEnv ? '调起系统预览窗，点预览窗左下角「分享」即可发送' : '在文件夹中定位',
                                        'aria-label': (shareEnv ? '分享 ' : '在文件夹中定位 ') + displayName,
                                        onClick: (e: { stopPropagation?: () => void }) => {
                                          e.stopPropagation?.()
                                          void openOrLocateImAttachment(a, shareEnv ? 'share' : 'locate')
                                        },
                                      }, shareEnv
                                        ? imSvg(['M10 2.5L13.5 6 10 9.5', 'M13 6H7.5a4 4 0 0 0-4 4v3.5'], 13)
                                        : imSvg(['M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.4 1.5h4.8A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z'], 13))
                                    })()
                                    : null,
                                )
                              }),
                            )
                            : null,
                        ),
                      )
                    }
                    const formatToolDurationLabel = (durationMs?: number): string => {
                      if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return ''
                      const ms = Math.round(durationMs)
                      if (ms < 1000) return `${ms} ms`
                      return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0).replace(/\.0$/, '')} s`
                    }
                    const renderThinkingBlock = (rawThinking?: string, key = 'think'): unknown => {
                      const txt = typeof rawThinking === 'string' ? rawThinking.trim() : ''
                      if (txt === '') return null
                      return h('details', { key, className: 'sw-im-think' },
                        h('summary', { className: 'sw-im-think-sum' },
                          h('span', { className: 'sw-im-think-ico', 'aria-hidden': 'true' }, '▸'),
                          h('span', null, `思考过程（约 ${txt.length} 字）`),
                        ),
                        h('div', { className: 'sw-im-think-body' }, txt),
                      )
                    }
                    const renderProcessBar = (proc: ImProcessGroupView, trailingThinking?: string, livePhaseForBar?: string): unknown => {
                      const expanded = expandedProcKeys[proc.key] === true
                      const trimmedTrailing = typeof trailingThinking === 'string' ? trailingThinking.trim() : ''
                      const lastStepThinking = proc.steps.length > 0 && typeof proc.steps[proc.steps.length - 1].thinking === 'string'
                        ? proc.steps[proc.steps.length - 1].thinking!.trim()
                        : ''
                      const showTrailingThinking = trimmedTrailing !== '' && trimmedTrailing !== lastStepThinking
                      const livePhase = typeof livePhaseForBar === 'string' ? livePhaseForBar.trim() : ''
                      const isLive = livePhase !== ''
                      const compactProcSummary = isLive ? proc.summaryText.replace(/^执行过程\s*·\s*/, '').trim() : ''
                      const headSummaryText = isLive
                        ? (compactProcSummary !== '' ? `${livePhase} · ${compactProcSummary}` : livePhase)
                        : proc.summaryText
                      const headSummaryTitle = isLive
                        ? `${livePhase}\n${proc.summaryText}`
                        : proc.summaryText
                      return h('div', {
                        key: proc.key,
                        className: 'sw-im-proc' + (isLive ? ' is-live' : ''),
                        'data-proc-key': proc.key,
                      },
                        h('button', {
                          type: 'button',
                          className: 'sw-im-proc-hd',
                          'aria-expanded': expanded,
                          onClick: () => setExpandedProcKeys((prev) => ({ ...prev, [proc.key]: !prev[proc.key] })),
                        },
                          h('span', {
                            className: 'sw-im-proc-dot' + (isLive ? ' is-run' : '') + (proc.hasError ? ' is-err' : ''),
                            'aria-hidden': 'true',
                          }),
                          h('span', { className: 'sw-im-proc-sum', title: headSummaryTitle }, headSummaryText),
                          h('span', { className: 'sw-im-proc-tog' }, expanded ? '收起 ▴' : '展开 ▾'),
                        ),
                        expanded
                          ? h('div', { className: 'sw-im-proc-body' },
                            ...proc.steps.map((st, sIdx) => h('div', { key: st.id + '-' + String(sIdx), className: 'sw-im-proc-step' },
                              renderThinkingBlock(st.thinking, 'think-' + st.id + '-' + String(sIdx)),
                              st.text !== ''
                                ? h('div', { className: 'sw-im-proc-txt' }, st.text)
                                : null,
                              st.tools.length > 0
                                ? h('div', { className: 'sw-im-proc-tools' },
                                  ...st.tools.map((t, tIdx) => {
                                    const lbl = doneLabelOfImTool(t)
                                    const isErr = t.ok === false
                                    const argsText = typeof t.argsText === 'string' ? t.argsText.trim() : ''
                                    const resultText = typeof t.resultText === 'string' ? t.resultText.trim() : ''
                                    const briefText = typeof t.brief === 'string' ? t.brief.trim() : ''
                                    const hasDetail = argsText !== '' || resultText !== '' || briefText !== ''
                                    const durLbl = formatToolDurationLabel(t.durationMs)
                                    const pillTitle = isErr && briefText !== ''
                                      ? `${t.name || lbl}（失败：${briefText}）`
                                      : `${t.name || lbl}${t.target ? `(${t.target})` : ''}（${isErr ? '失败' : '成功'}${durLbl !== '' ? ` · ${durLbl}` : ''}）`
                                    if (!hasDetail) {
                                      return h('span', {
                                        key: (t.name || 'tool') + '-' + String(tIdx),
                                        className: 'sw-im-proc-tool' + (isErr ? ' is-err' : ''),
                                        title: pillTitle,
                                      },
                                        h('span', { className: 'sw-im-proc-mark', 'aria-hidden': 'true' }, isErr ? '✗' : '✓'),
                                        h('span', null, lbl),
                                        durLbl !== '' ? h('span', { className: 'sw-im-tool-pill-dur' }, durLbl) : null,
                                      )
                                    }
                                    return h('details', {
                                      key: (t.name || 'tool') + '-' + String(tIdx),
                                      className: 'sw-im-tool-det',
                                    },
                                      h('summary', {
                                        className: 'sw-im-proc-tool is-clickable' + (isErr ? ' is-err' : ''),
                                        title: pillTitle + ' · 点击查看入参与返回',
                                      },
                                        h('span', { className: 'sw-im-proc-mark', 'aria-hidden': 'true' }, isErr ? '✗' : '✓'),
                                        h('span', null, lbl),
                                        durLbl !== '' ? h('span', { className: 'sw-im-tool-pill-dur' }, durLbl) : null,
                                        isErr && briefText !== '' ? h('span', { className: 'sw-im-proc-brief' }, briefText) : null,
                                        h('span', { className: 'sw-im-tool-caret', 'aria-hidden': 'true' }, '▾'),
                                      ),
                                      h('div', { className: 'sw-im-tool-card' },
                                        h('div', { className: 'sw-im-tool-card-hd' },
                                          h('code', { className: 'sw-im-tool-name' }, t.name || 'tool'),
                                          h('span', { className: 'sw-im-tool-stat' + (isErr ? ' is-err' : ' is-ok') }, isErr ? '失败' : '成功'),
                                          durLbl !== '' ? h('span', { className: 'sw-im-tool-dur' }, durLbl) : null,
                                        ),
                                        (() => {
                                          if (argsText === '') return null
                                          const readable = formatToolArgsReadable(argsText)
                                          if (readable.rows.length === 0) return null
                                          return h('div', { className: 'sw-im-tool-sec' },
                                            h('div', { className: 'sw-im-tool-lbl' }, '入参'),
                                            h('div', { className: 'sw-im-arg-list' },
                                              ...readable.rows.map((row, rIdx) => h('div', {
                                                key: String(rIdx),
                                                className: 'sw-im-arg-row' + (row.isMultiline ? ' is-multi' : ''),
                                              },
                                                h('span', { className: 'sw-im-arg-k' }, row.label),
                                                h('span', { className: 'sw-im-arg-v' + (row.isMultiline ? ' is-multi' : '') }, row.value),
                                              )),
                                            ),
                                            readable.rawJson != null
                                              ? h('details', { className: 'sw-im-arg-raw' },
                                                h('summary', { className: 'sw-im-arg-raw-sum' }, '查看原始参数'),
                                                h('pre', { className: 'sw-im-tool-code' }, readable.rawJson),
                                              )
                                              : null,
                                          )
                                        })(),
                                        (resultText !== '' || briefText !== '')
                                          ? (() => {
                                            const displayRes = resultText !== '' ? resultText : briefText
                                            const isTrunc = t.resultTruncated === true
                                            const totalChars = typeof t.resultChars === 'number' && Number.isFinite(t.resultChars) && t.resultChars > 0
                                              ? Math.floor(t.resultChars)
                                              : displayRes.length
                                            return h('div', { className: 'sw-im-tool-sec' },
                                              h('div', { className: 'sw-im-tool-lbl' }, isErr ? '返回（错误）' : '返回'),
                                              isTrunc
                                                ? h('div', { className: 'sw-im-tool-preview' },
                                                  h('pre', { className: 'sw-im-tool-preview-txt' }, displayRes + '...'),
                                                  h('div', { className: 'sw-im-tool-preview-bar' },
                                                    h('button', {
                                                      type: 'button',
                                                      className: 'sw-im-tool-more',
                                                      onClick: () => openToolOutputModal(t),
                                                    }, `查看完整内容（共 ${totalChars.toLocaleString('en-US')} 字）`),
                                                  ),
                                                )
                                                : h('pre', { className: 'sw-im-tool-code is-compact' }, displayRes),
                                            )
                                          })()
                                          : null,
                                      ),
                                    )
                                  }),
                                )
                                : null,
                            )),
                            showTrailingThinking
                              ? h('div', { key: proc.key + '-final-think', className: 'sw-im-proc-step' },
                                renderThinkingBlock(trimmedTrailing, 'think-final-' + proc.key),
                              )
                              : null,
                            isLive
                              ? h('div', {
                                key: proc.key + '-live-foot',
                                className: 'sw-im-proc-livefoot',
                                role: 'status',
                                'aria-live': 'polite',
                              },
                                h('span', { className: 'sw-im-thinking-dot', 'aria-hidden': 'true' }),
                                h('span', { className: 'sw-im-thinking-txt' }, livePhase),
                              )
                              : null,
                          )
                          : null,
                      )
                    }
                    const renderUiActions = (
                      acts?: ChatUiActionView[],
                      msgKey = 'msg',
                      extraSkipShortcutKeys?: ReadonlySet<string>,
                    ): unknown => {
                      if (!Array.isArray(acts) || acts.length === 0) return null
                      const cls = classifyMessageUiActions(acts, confirmLocalMap)
                      const confirmBlockedByThinking = isLatestAssistantMsg && isThinking
                      const confirmThinkingWaitTitle = '助手正在回复中，请待本轮输出完成后再确认'
                      const batchProg = batchConfirmState[msgKey]
                      const batchRunning = batchProg != null
                      const expiredExpanded = expandedExpiredMap[msgKey] === true
                      const shortcutsExpanded = expandedShortcutMap[msgKey] === true
                      const els: unknown[] = []
                      const shortcutEls: unknown[] = []
                      const expiredEls: unknown[] = []

                      interface ConfirmEntry {
                        act: ChatUiActionView
                        aIdx: number
                        tok: string
                        localState: ConfirmLocalEntry | undefined
                        status: 'pending' | 'confirmed' | 'cancelled' | 'superseded' | 'expired' | 'error'
                        details: string[]
                        titleText: string
                        followAct: ChatUiActionView | null
                        subLeaves: ConfirmSubNodeLeafView[]
                      }
                      const rawConfirmEntries: ConfirmEntry[] = []
                      const inlineFollowKeys = new Set<string>()
                      const confirmMentionedUnitIds = new Set<string>()
                      const confirmMentionedFiles = new Set<string>()
                      const otherActs: Array<{ act: ChatUiActionView; aIdx: number }> = []

                      acts.forEach((act, aIdx) => {
                        if (act.kind === 'confirm_action' && typeof act.confirmToken === 'string' && act.confirmToken.trim() !== '') {
                          const tok = act.confirmToken.trim()
                          const localState = confirmLocalMap[tok]
                          const status = localState?.status ?? act.confirmStatus ?? 'pending'
                          const details = Array.isArray(act.confirmDetails) ? act.confirmDetails : []
                          const titleText = formatConfirmActionTitle(act)
                          const followAct = resolveConfirmFollowUiAction(act, localState)
                          const actForLeaves: ChatUiActionView = act.confirmStatus === status
                            ? act
                            : { ...act, confirmStatus: status === 'error' ? 'pending' : status }
                          const subLeaves = parseConfirmSubNodeLeaves(actForLeaves, followAct, props.nodes)
                          if (followAct != null) {
                            inlineFollowKeys.add(uiActionTargetKey(followAct))
                            for (const rk of uiActionResourceKeys(followAct)) {
                              inlineFollowKeys.add(rk)
                            }
                          }
                          for (const leaf of subLeaves) {
                            for (const rk of uiActionResourceKeys(leaf.uiAction)) {
                              inlineFollowKeys.add(rk)
                            }
                          }
                          for (const rk of uiActionResourceKeys(act)) {
                            inlineFollowKeys.add(rk)
                          }
                          const descBlob = [act.confirmSummary, act.confirmPreview, ...details]
                            .filter((s): s is string => typeof s === 'string' && s.trim() !== '')
                            .join('\n')
                          if (descBlob !== '') {
                            const uidRe = /\b([a-z]{2,12}[-_]?\d{1,4})\b/g
                            let um: RegExpExecArray | null
                            while ((um = uidRe.exec(descBlob)) !== null) {
                              confirmMentionedUnitIds.add(um[1])
                            }
                            const pathRe = /(_源[\\/][^\s「」"'（）()]+?\.(?:xlsx|svg|md|docx|pdf|pptx))/gi
                            let pm: RegExpExecArray | null
                            while ((pm = pathRe.exec(descBlob)) !== null) {
                              const normP = pm[1].replace(/\\/g, '/').toLowerCase()
                              confirmMentionedFiles.add(normP)
                              const base = normP.split('/').pop()
                              if (base) confirmMentionedFiles.add(base)
                            }
                            const quotedFileRe = /「([^」]+?\.(?:xlsx|svg|docx|pdf|pptx))」/gi
                            let qm: RegExpExecArray | null
                            while ((qm = quotedFileRe.exec(descBlob)) !== null) {
                              const normQ = qm[1].trim().replace(/\\/g, '/').toLowerCase()
                              confirmMentionedFiles.add(normQ)
                              const base = normQ.split('/').pop()
                              if (base) confirmMentionedFiles.add(base)
                            }
                          }
                          rawConfirmEntries.push({ act, aIdx, tok, localState, status, details, titleText, followAct, subLeaves })
                          return
                        }
                        otherActs.push({ act, aIdx })
                      })

                      const hasNonSuperseded = rawConfirmEntries.some((e) => e.status !== 'superseded')
                      const confirmEntries = rawConfirmEntries.length >= 2 && hasNonSuperseded
                        ? rawConfirmEntries.filter((e) => e.status !== 'superseded')
                        : rawConfirmEntries
                      const hasSpecificResourceConfirm = rawConfirmEntries.some((entry) => {
                        const fk = entry.followAct?.kind
                        if (fk === 'open_unit' || fk === 'open_xlsx' || fk === 'open_deliverable') return true
                        if ((entry.act.unitId ?? '').trim() !== '' || (entry.act.fileRel ?? '').trim() !== '' || (entry.act.deliverableId ?? '').trim() !== '') return true
                        const txt = [entry.act.confirmSummary, entry.act.confirmPreview, ...entry.details].filter(Boolean).join(' ')
                        return /节点|章节|正文|表格|\.xlsx|SVG|矢量图|PPT|配套材料|封面|格式/i.test(txt)
                      })

                      const seenShortcutKeys = new Set<string>(inlineFollowKeys)
                      if (extraSkipShortcutKeys != null) {
                        for (const k of extraSkipShortcutKeys) seenShortcutKeys.add(k)
                      }
                      let usedPrimaryShortcut = false
                      for (const { act, aIdx } of otherActs) {
                        if (hasSpecificResourceConfirm && act.kind === 'open_project') continue
                        const k = uiActionTargetKey(act)
                        const rKeys = uiActionResourceKeys(act)
                        if (seenShortcutKeys.has(k) || rKeys.some((rk) => seenShortcutKeys.has(rk))) continue
                        const actUid = (act.unitId ?? '').trim()
                        if (actUid !== '' && confirmMentionedUnitIds.has(actUid)) continue
                        const actFileRel = (act.fileRel ?? '').trim().replace(/\\/g, '/').toLowerCase()
                        if (actFileRel !== '') {
                          const actFileBase = actFileRel.split('/').pop() ?? ''
                          if (confirmMentionedFiles.has(actFileRel) || (actFileBase !== '' && confirmMentionedFiles.has(actFileBase))) continue
                        }
                        seenShortcutKeys.add(k)
                        for (const rk of rKeys) seenShortcutKeys.add(rk)
                        const isSoftPri = confirmEntries.length === 0
                          && !usedPrimaryShortcut
                          && (act.kind === 'open_project' || act.kind === 'open_unit' || act.kind === 'open_xlsx')
                        if (isSoftPri) usedPrimaryShortcut = true
                        shortcutEls.push(
                          h('button', {
                            key: act.kind + '-' + String(aIdx),
                            type: 'button',
                            className: isSoftPri ? 'sw-im-uiact is-soft-pri' : 'sw-im-uiact',
                            onClick: () => { triggerUiAction(act) },
                          }, uiActionLabelOf(act)),
                        )
                      }

                      const renderConfirmSubList = (subLeaves: ConfirmSubNodeLeafView[], keyPrefix: string): unknown => h(
                        'div',
                        { className: 'sw-im-confirm-sublist' },
                        ...subLeaves.map((leaf, li) => h(
                          'div',
                          { key: keyPrefix + '-leaf-' + leaf.unitId + '-' + String(li), className: 'sw-im-confirm-subrow' },
                          h('div', { className: 'sw-im-confirm-subrow-main', title: leaf.rawText },
                            h('span', { className: 'sw-im-confirm-subidx' }, String(li + 1) + '.'),
                            h('span', { className: 'sw-im-confirm-subtitle' }, leaf.title),
                            leaf.summary !== ''
                              ? h('span', { className: 'sw-im-confirm-subsum' }, `（${leaf.summary}）`)
                              : null,
                          ),
                          h('div', { className: 'sw-im-confirm-subrow-acts' },
                            h('button', {
                              type: 'button',
                              className: 'sw-im-uiact sw-im-row-follow',
                              title: leaf.uiAction.label ?? uiActionLabelOf(leaf.uiAction),
                              onClick: (e: { stopPropagation?: () => void }) => {
                                e?.stopPropagation?.()
                                triggerUiAction(leaf.uiAction)
                              },
                            }, compactFollowActionLabel(leaf.uiAction)),
                          ),
                        )),
                      )

                      const renderConfirmRow = (item: ConfirmEntry, rowIdx: number): unknown => {
                        const busy = confirmBusyMap[item.tok] === true || batchRunning
                        const detailKey = msgKey + ':' + item.tok
                        const detailOpen = expandedConfirmDetailMap[detailKey] === true
                        const isSubContainer = item.subLeaves.length >= 2
                        const isPendingOrError = item.status === 'pending' || item.status === 'error'
                        const toggleDetail = (): void => {
                          setExpandedConfirmDetailMap((prev) => ({ ...prev, [detailKey]: !detailOpen }))
                        }
                        const fullErrMsg = (item.localState?.message ?? '').trim() || '执行失败，请重试'
                        const shortErrMsg = summarizeConfirmErrorMessage(fullErrMsg, 36)
                        const statusLabel = item.status === 'confirmed'
                          ? '✓ 已确认'
                          : (item.status === 'cancelled'
                            ? '已取消'
                            : (item.status === 'superseded'
                              ? '已替代'
                              : (item.status === 'error' ? `✗ 执行失败：${shortErrMsg}` : '已过期')))
                        const rowTooltip = !isSubContainer && !isPendingOrError && item.details.length > 0
                          ? [item.act.confirmPreview ?? item.titleText, ...item.details].filter(Boolean).join('\n')
                          : (item.act.confirmPreview ?? item.titleText)
                        const pendingToggleBtn = isSubContainer
                          ? h('button', {
                            key: 'row-subtoggle-' + item.tok,
                            type: 'button',
                            className: 'sw-im-confirm-donebar-toggle sw-im-row-toggle',
                            'aria-expanded': detailOpen,
                            onClick: (e: { stopPropagation?: () => void }) => {
                              e?.stopPropagation?.()
                              toggleDetail()
                            },
                          }, detailOpen ? '收起 ▴' : `展开 (${item.subLeaves.length}) ▾`)
                          : (item.details.length > 0
                            ? h('button', {
                              key: 'row-detail-' + item.tok,
                              type: 'button',
                              className: 'sw-im-confirm-donebar-toggle sw-im-row-toggle',
                              'aria-expanded': detailOpen,
                              onClick: (e: { stopPropagation?: () => void }) => {
                                e?.stopPropagation?.()
                                toggleDetail()
                              },
                            }, detailOpen ? '收起 ▴' : '明细 ▾')
                            : null)
                        const remainingPendingCount = confirmEntries.filter((e) => (e.status === 'pending' || e.status === 'error') && e.tok !== item.tok).length
                        return h('div', { key: 'confirm-row-' + item.tok + '-' + String(item.aIdx), className: 'sw-im-confirm-row' + (item.status === 'error' ? ' is-error' : '') },
                          h('div', {
                            className: 'sw-im-confirm-row-main' + (isSubContainer ? ' is-clickable' : ''),
                            ...(isSubContainer ? { onClick: toggleDetail } : {}),
                          },
                            h('span', { className: 'sw-im-confirm-idx' }, '#' + String(rowIdx + 1)),
                            h('span', {
                              className: 'sw-im-confirm-row-title',
                              title: rowTooltip,
                            }, item.titleText),
                          ),
                          h('div', { className: 'sw-im-confirm-row-acts' },
                            item.status === 'pending'
                              ? [
                                pendingToggleBtn,
                                h('button', {
                                  key: 'row-ok-' + item.tok,
                                  type: 'button',
                                  disabled: busy || confirmBlockedByThinking,
                                  className: 'sw-im-uiact sw-im-row-ok',
                                  title: confirmBlockedByThinking ? confirmThinkingWaitTitle : (item.act.confirmPreview ?? ''),
                                  onClick: () => {
                                    const priorConfirmedItems = confirmEntries
                                      .filter((e) => e.tok !== item.tok && e.status === 'confirmed')
                                      .map((e) => ({ title: e.titleText, message: e.localState?.message ?? e.act.confirmResult }))
                                    void handleConfirmUiAction(item.tok, 'confirm', {
                                      autoReceipt: {
                                        enabled: isLatestAssistantMsg,
                                        remainingPendingCount,
                                        title: item.titleText,
                                        ...(priorConfirmedItems.length > 0 ? { priorConfirmedItems } : {}),
                                      },
                                    })
                                  },
                                }, confirmBusyMap[item.tok] === true ? '执行中…' : '确认'),
                                h('button', {
                                  key: 'row-cancel-' + item.tok,
                                  type: 'button',
                                  disabled: busy,
                                  className: 'sw-im-uiact is-cancel',
                                  onClick: () => { void handleConfirmUiAction(item.tok, 'cancel') },
                                }, '取消'),
                              ]
                              : (item.status === 'error'
                                ? [
                                  pendingToggleBtn,
                                  h('span', {
                                    key: 'row-badge-' + item.tok,
                                    className: 'sw-im-confirm-badge is-error',
                                    title: fullErrMsg,
                                  }, statusLabel),
                                  h('button', {
                                    key: 'row-retry-' + item.tok,
                                    type: 'button',
                                    disabled: busy,
                                    className: 'sw-im-uiact sw-im-row-retry',
                                    title: '重新执行该项操作',
                                    onClick: () => {
                                      const priorConfirmedItems = confirmEntries
                                        .filter((e) => e.tok !== item.tok && e.status === 'confirmed')
                                        .map((e) => ({ title: e.titleText, message: e.localState?.message ?? e.act.confirmResult }))
                                      void handleConfirmUiAction(item.tok, 'confirm', {
                                        autoReceipt: {
                                          enabled: isLatestAssistantMsg,
                                          remainingPendingCount,
                                          title: item.titleText,
                                          ...(priorConfirmedItems.length > 0 ? { priorConfirmedItems } : {}),
                                        },
                                      })
                                    },
                                  }, confirmBusyMap[item.tok] === true ? '执行中…' : '重试'),
                                  h('button', {
                                    key: 'row-feedback-' + item.tok,
                                    type: 'button',
                                    disabled: busy || sending || isThinking,
                                    className: 'sw-im-uiact sw-im-row-feedback',
                                    title: (isThinking || sending)
                                      ? '助手正在回复中，请待本轮输出完成后再发送'
                                      : '将完整报错发给助手修正后重新提交',
                                    onClick: () => {
                                      const confirmedList = confirmEntries
                                        .filter((e) => e.tok !== item.tok && e.status === 'confirmed')
                                        .map((e) => ({ title: e.titleText, message: e.localState?.message ?? e.act.confirmResult }))
                                      const feedbackMsg = buildConfirmFailureFeedbackMessage({
                                        ...(confirmedList.length > 0 ? { confirmed: confirmedList } : {}),
                                        failed: [{ title: item.titleText, error: fullErrMsg }],
                                      })
                                      void handleSend(feedbackMsg, { ignoreStaged: true })
                                    },
                                  }, '发给助手修复'),
                                  h('button', {
                                    key: 'row-cancel-' + item.tok,
                                    type: 'button',
                                    disabled: busy,
                                    className: 'sw-im-uiact is-cancel',
                                    onClick: () => { void handleConfirmUiAction(item.tok, 'cancel') },
                                  }, '取消'),
                                ]
                                : [
                                  h('span', {
                                    key: 'row-badge-' + item.tok,
                                    className: 'sw-im-confirm-badge is-' + item.status,
                                    title: item.localState?.message ?? item.act.confirmResult ?? item.act.confirmPreview ?? item.titleText,
                                  }, statusLabel),
                                  isSubContainer
                                    ? h('button', {
                                      key: 'row-subtoggle-' + item.tok,
                                      type: 'button',
                                      className: 'sw-im-confirm-donebar-toggle sw-im-row-toggle',
                                      'aria-expanded': detailOpen,
                                      onClick: (e: { stopPropagation?: () => void }) => {
                                        e?.stopPropagation?.()
                                        toggleDetail()
                                      },
                                    }, detailOpen ? '收起 ▴' : `展开 (${item.subLeaves.length}) ▾`)
                                    : (item.followAct != null
                                      ? h('button', {
                                        key: 'row-follow-' + item.tok,
                                        type: 'button',
                                        className: 'sw-im-uiact sw-im-row-follow',
                                        title: uiActionLabelOf(item.followAct),
                                        onClick: () => { triggerUiAction(item.followAct!) },
                                      }, compactFollowActionLabel(item.followAct))
                                      : null),
                                ]),
                          ),
                          detailOpen && isSubContainer
                            ? renderConfirmSubList(item.subLeaves, 'row-' + item.tok)
                            : (detailOpen && isPendingOrError && item.details.length > 0
                              ? h('div', { className: 'sw-im-confirm-card-list sw-im-confirm-row-details' },
                                item.details.map((line, di) => h('div', { key: 'd-' + String(di), className: 'sw-im-confirm-card-item' }, line)),
                              )
                              : null),
                        )
                      }

                      if (confirmEntries.length === 1) {
                        const item = confirmEntries[0]
                        const busy = confirmBusyMap[item.tok] === true || batchRunning
                        const detailKey = msgKey + ':' + item.tok
                        const detailOpen = expandedConfirmDetailMap[detailKey] === true
                        const isSubContainer = item.subLeaves.length >= 2
                        const toggleDetail = (): void => {
                          setExpandedConfirmDetailMap((prev) => ({ ...prev, [detailKey]: !detailOpen }))
                        }
                        if (item.status === 'pending' || item.status === 'error') {
                          const isError = item.status === 'error'
                          const fullErrMsg = (item.localState?.message ?? '').trim() || '执行失败，请重试'
                          const shortErrMsg = summarizeConfirmErrorMessage(fullErrMsg, 64)
                          const rawLabel = (item.act.label || '').trim()
                          const okLabel = isError ? '重试' : (rawLabel || '确认执行')
                          const okBtn = h('button', {
                            key: 'confirm-ok-' + item.tok + '-' + String(item.aIdx),
                            type: 'button',
                            disabled: busy || (!isError && confirmBlockedByThinking),
                            className: isError ? 'sw-im-uiact sw-im-row-retry' : 'sw-im-uiact is-pri',
                            title: isError
                              ? '重新执行该项操作'
                              : (confirmBlockedByThinking ? confirmThinkingWaitTitle : (item.act.confirmPreview ?? '')),
                            onClick: () => {
                              void handleConfirmUiAction(item.tok, 'confirm', {
                                autoReceipt: {
                                  enabled: isLatestAssistantMsg,
                                  remainingPendingCount: 0,
                                  title: item.titleText,
                                },
                              })
                            },
                          }, confirmBusyMap[item.tok] === true ? '执行中…' : okLabel)
                          const feedbackBtn = isError
                            ? h('button', {
                              key: 'confirm-feedback-' + item.tok + '-' + String(item.aIdx),
                              type: 'button',
                              disabled: busy || sending || isThinking,
                              className: 'sw-im-uiact sw-im-row-feedback',
                              title: (isThinking || sending)
                                ? '助手正在回复中，请待本轮输出完成后再发送'
                                : '将完整报错发给助手修正后重新提交',
                              onClick: () => {
                                const feedbackMsg = buildConfirmFailureFeedbackMessage({
                                  failed: [{ title: item.titleText, error: fullErrMsg }],
                                })
                                void handleSend(feedbackMsg, { ignoreStaged: true })
                              },
                            }, '发给助手修复')
                            : null
                          const cancelBtn = h('button', {
                            key: 'confirm-cancel-' + item.tok + '-' + String(item.aIdx),
                            type: 'button',
                            disabled: busy,
                            className: 'sw-im-uiact is-cancel',
                            onClick: () => { void handleConfirmUiAction(item.tok, 'cancel') },
                          }, '取消')
                          els.push(
                            h('div', { key: 'confirm-card-' + item.tok + '-' + String(item.aIdx), className: 'sw-im-confirm-card' + (isError ? ' is-error' : '') },
                              h('div', { className: 'sw-im-confirm-card-head' },
                                h('span', { className: 'sw-im-confirm-card-title', title: item.act.confirmPreview ?? item.titleText }, item.titleText),
                                isSubContainer
                                  ? h('button', {
                                    type: 'button',
                                    className: 'sw-im-confirm-donebar-toggle sw-im-row-toggle',
                                    'aria-expanded': detailOpen,
                                    onClick: toggleDetail,
                                  }, detailOpen ? '收起 ▴' : `展开 (${item.subLeaves.length}) ▾`)
                                  : (item.details.length > 0
                                    ? h('button', {
                                      type: 'button',
                                      className: 'sw-im-confirm-donebar-toggle sw-im-row-toggle',
                                      'aria-expanded': detailOpen,
                                      onClick: toggleDetail,
                                    }, detailOpen ? '收起 ▴' : '明细 ▾')
                                    : null),
                              ),
                              isError
                                ? h('div', { className: 'sw-im-confirm-err-line', title: fullErrMsg }, `✗ 执行失败：${shortErrMsg}`)
                                : null,
                              detailOpen && isSubContainer
                                ? renderConfirmSubList(item.subLeaves, 'card-' + item.tok)
                                : (detailOpen && item.details.length > 0
                                  ? h('div', { className: 'sw-im-confirm-card-list' },
                                    item.details.map((line, di) => h('div', { key: 'd-' + String(di), className: 'sw-im-confirm-card-item' }, line)),
                                  )
                                  : null),
                              h('div', { className: 'sw-im-confirm-card-btns' }, okBtn, feedbackBtn, cancelBtn),
                            ),
                          )
                        } else {
                          const badgeLabel = item.status === 'confirmed'
                            ? '✓ 已确认'
                            : (item.status === 'cancelled'
                              ? '已取消'
                              : (item.status === 'superseded' ? '已替代' : '已过期'))
                          const hasShortTitle = item.titleText !== '' && item.titleText !== '确认执行' && item.titleText !== '待确认操作'
                          const doneTitle = hasShortTitle
                            ? item.titleText
                            : (item.status === 'superseded'
                              ? '已由新方案替代'
                              : (item.status === 'expired' ? '已过期，请重新发起' : (item.status === 'cancelled' ? '已取消操作' : '已完成执行')))
                          const baseHoverTitle = item.localState?.message ?? item.act.confirmResult ?? item.act.confirmPreview ?? item.titleText
                          const hoverTitle = !isSubContainer && item.details.length > 0
                            ? [baseHoverTitle, ...item.details].filter(Boolean).join('\n')
                            : baseHoverTitle
                          if (item.status === 'expired' && cls.shouldCollapseExpired) {
                            expiredEls.push(
                              h('span', {
                                key: 'confirm-badge-' + item.tok + '-' + String(item.aIdx),
                                className: 'sw-im-confirm-badge is-expired',
                                title: hoverTitle,
                              }, hasShortTitle ? `已过期 · ${item.titleText}` : '已过期，请重新发起'),
                            )
                          } else if (isSubContainer) {
                            els.push(
                              h('div', {
                                key: 'confirm-done-single-group-' + item.tok + '-' + String(item.aIdx),
                                className: 'sw-im-confirm-donewrap' + (detailOpen ? ' is-open' : ''),
                              },
                                h('div', {
                                  className: 'sw-im-confirm-donebar is-' + item.status + ' is-clickable',
                                  onClick: toggleDetail,
                                },
                                  h('span', { className: 'sw-im-confirm-donebar-badge is-' + item.status }, badgeLabel),
                                  h('span', { className: 'sw-im-confirm-donebar-title', title: hoverTitle }, doneTitle),
                                  h('div', { className: 'sw-im-confirm-donebar-acts' },
                                    h('button', {
                                      type: 'button',
                                      className: 'sw-im-confirm-donebar-toggle',
                                      'aria-expanded': detailOpen,
                                      onClick: (e: { stopPropagation?: () => void }) => {
                                        e?.stopPropagation?.()
                                        toggleDetail()
                                      },
                                    }, detailOpen ? '收起 ▴' : `展开 (${item.subLeaves.length}) ▾`),
                                  ),
                                ),
                                detailOpen
                                  ? renderConfirmSubList(item.subLeaves, 'single-' + item.tok)
                                  : null,
                              ),
                            )
                          } else {
                            const followAct = item.status === 'confirmed' ? item.followAct : null
                            els.push(
                              h('div', {
                                key: 'confirm-done-bar-' + item.tok + '-' + String(item.aIdx),
                                className: 'sw-im-confirm-donebar is-' + item.status,
                              },
                                h('span', { className: 'sw-im-confirm-donebar-badge is-' + item.status }, badgeLabel),
                                h('span', { className: 'sw-im-confirm-donebar-title', title: hoverTitle }, doneTitle),
                                followAct != null
                                  ? h('div', { className: 'sw-im-confirm-donebar-acts' },
                                    h('button', {
                                      key: 'confirm-follow-' + item.tok + '-' + String(item.aIdx),
                                      type: 'button',
                                      className: 'sw-im-uiact sw-im-row-follow',
                                      title: uiActionLabelOf(followAct),
                                      onClick: () => { triggerUiAction(followAct) },
                                    }, compactFollowActionLabel(followAct)),
                                  )
                                  : null,
                              ),
                            )
                          }
                        }
                      } else if (confirmEntries.length >= 2) {
                        const totalCount = confirmEntries.length
                        const pendingCount = confirmEntries.filter((e) => e.status === 'pending').length
                        const errorCount = confirmEntries.filter((e) => e.status === 'error').length
                        const confirmedCount = confirmEntries.filter((e) => e.status === 'confirmed').length
                        const cancelledCount = confirmEntries.filter((e) => e.status === 'cancelled').length
                        const expiredCount = confirmEntries.filter((e) => e.status === 'expired').length
                        const supersededCount = confirmEntries.filter((e) => e.status === 'superseded').length
                        const groupExpanded = expandedConfirmGroupMap[msgKey] === true
                        const toggleGroup = (): void => {
                          setExpandedConfirmGroupMap((prev) => ({ ...prev, [msgKey]: !groupExpanded }))
                        }

                        if (pendingCount === 0 && errorCount === 0) {
                          if (supersededCount === totalCount) {
                            els.push(
                              h('div', {
                                key: 'confirm-done-superseded-' + msgKey,
                                className: 'sw-im-confirm-donebar is-superseded',
                              },
                                h('span', { className: 'sw-im-confirm-donebar-badge is-superseded' }, '已替代'),
                                h('span', {
                                  className: 'sw-im-confirm-donebar-title',
                                  title: `共 ${totalCount} 项前序操作已由新方案替代`,
                                }, `已由新方案替代（${totalCount} 项）`),
                              ),
                            )
                          } else {
                            const doneTone = confirmedCount > 0
                              ? 'confirmed'
                              : (expiredCount === totalCount ? 'expired' : 'cancelled')
                            const doneBadge = confirmedCount > 0
                              ? '✓ 已确认'
                              : (cancelledCount === totalCount
                                ? '已取消'
                                : (expiredCount === totalCount ? '已过期' : '已处理'))
                            const previewPool = confirmedCount > 0
                              ? confirmEntries.filter((e) => e.status === 'confirmed')
                              : confirmEntries
                            const shortPreviewNames: string[] = []
                            for (const entry of previewPool) {
                              if (shortPreviewNames.length >= 2) break
                              const quoted = entry.titleText.match(/[「《]([^」》]+)[」》]/)
                              const candName = (quoted ? quoted[1] : entry.titleText).trim()
                              if (candName !== '' && !shortPreviewNames.includes(candName)) {
                                shortPreviewNames.push(candName.length > 18 ? candName.slice(0, 17) + '…' : candName)
                              }
                            }
                            const previewSuffix = shortPreviewNames.length > 0
                              ? `（${shortPreviewNames.join('、')}${previewPool.length > shortPreviewNames.length ? ' 等' : ''}）`
                              : ''
                            const doneSummaryText = confirmedCount === totalCount
                              ? `已确认 ${confirmedCount} 项修改${previewSuffix}`
                              : (cancelledCount === totalCount
                                ? `已取消 ${cancelledCount} 项操作${previewSuffix}`
                                : (expiredCount === totalCount
                                  ? `已过期 ${expiredCount} 项操作`
                                  : `已处理 ${totalCount} 项（确认 ${confirmedCount}${cancelledCount > 0 ? ` · 取消 ${cancelledCount}` : ''}${expiredCount > 0 ? ` · 过期 ${expiredCount}` : ''}）`))
                            const doneTooltip = confirmEntries.map((e, i) => `${i + 1}. ${e.titleText}`).join('\n')

                            els.push(
                              h('div', {
                                key: 'confirm-done-group-' + msgKey,
                                className: 'sw-im-confirm-donewrap' + (groupExpanded ? ' is-open' : ''),
                              },
                                h('div', {
                                  className: 'sw-im-confirm-donebar is-' + doneTone + ' is-clickable',
                                  onClick: toggleGroup,
                                },
                                  h('span', { className: 'sw-im-confirm-donebar-badge is-' + doneTone }, doneBadge),
                                  h('span', { className: 'sw-im-confirm-donebar-title', title: doneTooltip }, doneSummaryText),
                                  h('div', { className: 'sw-im-confirm-donebar-acts' },
                                    h('button', {
                                      type: 'button',
                                      className: 'sw-im-confirm-donebar-toggle',
                                      'aria-expanded': groupExpanded,
                                      onClick: (e: { stopPropagation?: () => void }) => {
                                        e?.stopPropagation?.()
                                        toggleGroup()
                                      },
                                    }, groupExpanded ? '收起 ▴' : `展开 (${totalCount}) ▾`),
                                  ),
                                ),
                                groupExpanded
                                  ? h('div', { className: 'sw-im-confirm-list sw-im-confirm-donewrap-list' },
                                    ...confirmEntries.map((item, rowIdx) => renderConfirmRow(item, rowIdx)),
                                  )
                                  : null,
                              ),
                            )
                          }
                        } else {
                          const groupTitle = pendingCount > 0
                            ? (errorCount > 0
                              ? `待确认操作 · 待处理 ${pendingCount} / 共 ${totalCount} 项（${errorCount} 项执行失败）`
                              : `待确认操作 · 待处理 ${pendingCount} / 共 ${totalCount} 项`)
                            : `审批清单 · 执行失败 ${errorCount} / 共 ${totalCount} 项`
                          const GROUP_PREVIEW_LIMIT = 5
                          const visibleEntries = !groupExpanded && totalCount > GROUP_PREVIEW_LIMIT
                            ? confirmEntries.slice(0, GROUP_PREVIEW_LIMIT)
                            : confirmEntries
                          const batchOkLabel = batchRunning && batchProg.decision === 'confirm'
                            ? `正在执行（${batchProg.done}/${batchProg.total}）…`
                            : `全部确认执行（${cls.pendingConfirmTokens.length}项）`
                          const batchRetryLabel = batchRunning && batchProg.decision === 'confirm'
                            ? `正在重试（${batchProg.done}/${batchProg.total}）…`
                            : `全部重试（${cls.errorConfirmTokens.length}项）`
                          const batchCancelLabel = batchRunning && batchProg.decision === 'cancel'
                            ? `正在取消（${batchProg.done}/${batchProg.total}）…`
                            : '全部取消'
                          const titlesByToken: Record<string, string> = {}
                          for (const entry of confirmEntries) {
                            titlesByToken[entry.tok] = entry.titleText
                          }

                          els.push(
                            h('div', { key: 'confirm-group-' + msgKey, className: 'sw-im-confirm-group' },
                              h('div', { className: 'sw-im-confirm-group-hd' },
                                h('span', { className: 'sw-im-confirm-group-title' }, groupTitle),
                                cls.shouldShowBatchBar
                                  ? h('div', { className: 'sw-im-confirm-group-acts' },
                                    h('button', {
                                      type: 'button',
                                      disabled: batchRunning || confirmBlockedByThinking,
                                      className: 'sw-im-uiact is-pri',
                                      title: confirmBlockedByThinking ? confirmThinkingWaitTitle : '',
                                      onClick: () => {
                                        const priorConfirmedItems = confirmEntries
                                          .filter((e) => e.status === 'confirmed')
                                          .map((e) => ({ title: e.titleText, message: e.localState?.message ?? e.act.confirmResult }))
                                        void handleBatchConfirmUiActions(msgKey, cls.pendingConfirmTokens, 'confirm', {
                                          autoReceipt: isLatestAssistantMsg,
                                          titlesByToken,
                                          ...(priorConfirmedItems.length > 0 ? { priorConfirmedItems } : {}),
                                        })
                                      },
                                    }, batchOkLabel),
                                    h('button', {
                                      type: 'button',
                                      disabled: batchRunning,
                                      className: 'sw-im-uiact is-cancel',
                                      onClick: () => { void handleBatchConfirmUiActions(msgKey, cls.pendingConfirmTokens, 'cancel') },
                                    }, batchCancelLabel),
                                  )
                                  : (cls.pendingConfirmTokens.length === 0 && cls.errorConfirmTokens.length >= 1
                                    ? h('div', { className: 'sw-im-confirm-group-acts' },
                                      cls.errorConfirmTokens.length >= 2
                                        ? h('button', {
                                          type: 'button',
                                          disabled: batchRunning,
                                          className: 'sw-im-uiact sw-im-row-retry',
                                          onClick: () => {
                                            const priorConfirmedItems = confirmEntries
                                              .filter((e) => e.status === 'confirmed')
                                              .map((e) => ({ title: e.titleText, message: e.localState?.message ?? e.act.confirmResult }))
                                            void handleBatchConfirmUiActions(msgKey, cls.errorConfirmTokens, 'confirm', {
                                              autoReceipt: isLatestAssistantMsg,
                                              titlesByToken,
                                              ...(priorConfirmedItems.length > 0 ? { priorConfirmedItems } : {}),
                                            })
                                          },
                                        }, batchRetryLabel)
                                        : null,
                                      h('button', {
                                        type: 'button',
                                        disabled: batchRunning || sending || isThinking,
                                        className: 'sw-im-uiact sw-im-row-feedback',
                                        title: (isThinking || sending)
                                          ? '助手正在回复中，请待本轮输出完成后再发送'
                                          : (confirmedCount > 0
                                            ? '将本组已确认结果与全部失败报错汇总发给助手修正'
                                            : '将本组完整报错汇总发给助手修正'),
                                        onClick: () => {
                                          const confirmedList = confirmEntries
                                            .filter((e) => e.status === 'confirmed')
                                            .map((e) => ({ title: e.titleText, message: e.localState?.message ?? e.act.confirmResult }))
                                          const failedList = confirmEntries
                                            .filter((e) => e.status === 'error')
                                            .map((e) => ({
                                              title: e.titleText,
                                              error: (e.localState?.message ?? '').trim() || '执行失败，请重试',
                                            }))
                                          const feedbackMsg = buildConfirmFailureFeedbackMessage({
                                            ...(confirmedList.length > 0 ? { confirmed: confirmedList } : {}),
                                            failed: failedList,
                                          })
                                          void handleSend(feedbackMsg, { ignoreStaged: true })
                                        },
                                      }, confirmedCount > 0 ? '反馈结果给助手修复' : '发报错给助手修复'),
                                    )
                                    : null),
                              ),
                              h('div', { className: 'sw-im-confirm-list' },
                                ...visibleEntries.map((item, rowIdx) => renderConfirmRow(item, rowIdx)),
                              ),
                              totalCount > GROUP_PREVIEW_LIMIT
                                ? h('button', {
                                  type: 'button',
                                  className: 'sw-im-confirm-group-more',
                                  onClick: () => setExpandedConfirmGroupMap((prev) => ({ ...prev, [msgKey]: !groupExpanded })),
                                }, groupExpanded ? '收起清单 ▴' : `展开其余 ${totalCount - GROUP_PREVIEW_LIMIT} 项 ▾`)
                                : null,
                            ),
                          )
                        }
                      }

                      if (shortcutEls.length > 5) {
                        els.push(
                          h('div', { key: 'shortcut-wrap-' + msgKey, className: 'sw-im-expired-wrap' },
                            h('button', {
                              type: 'button',
                              className: 'sw-im-expired-toggle',
                              onClick: () => setExpandedShortcutMap((prev) => ({ ...prev, [msgKey]: !shortcutsExpanded })),
                            }, shortcutsExpanded
                              ? `快捷查看列表（${shortcutEls.length}项）· 点击收起`
                              : `快捷查看列表（${shortcutEls.length}项）· 点击展开`),
                            shortcutsExpanded
                              ? h('div', { className: 'sw-im-shortcut-list' }, ...shortcutEls)
                              : null,
                          ),
                        )
                      } else if (shortcutEls.length > 0) {
                        els.push(...shortcutEls)
                      }

                      if (cls.shouldCollapseExpired && expiredEls.length > 0) {
                        els.push(
                          h('div', { key: 'expired-wrap-' + msgKey, className: 'sw-im-expired-wrap' },
                            h('button', {
                              type: 'button',
                              className: 'sw-im-expired-toggle',
                              onClick: () => setExpandedExpiredMap((prev) => ({ ...prev, [msgKey]: !expiredExpanded })),
                            }, expiredExpanded
                              ? `已过期动作（${expiredEls.length}项）· 点击收起`
                              : `已过期动作（${expiredEls.length}项）· 点击展开`),
                            expiredExpanded
                              ? h('div', { className: 'sw-im-expired-list' }, ...expiredEls)
                              : null,
                          ),
                        )
                      }

                      if (
                        !isHomeDir
                        && !isGlobalActive
                        && props.dir.trim() !== ''
                        && !sending
                        && isLastVisibleAssistantBlock
                        && confirmEntries.length > 0
                      ) {
                        const hasPendingOrError = confirmEntries.some((e) => e.status === 'pending' || e.status === 'error')
                        const confirmedEntries = confirmEntries.filter((e) => e.status === 'confirmed')
                        if (!hasPendingOrError && confirmedEntries.length > 0) {
                          const DELIVERABLE_OR_ASSEMBLE_RE = /\b(?:edit_ppt|create_deliverable|edit_deliverable|generate_deliverable|export_deliverable|assemble_doc)\b|PPT|幻灯片|配套材料|合稿出稿|导出\s*(?:Word|PDF|docx|pdf)|全局(?:节点|场景|格式|知识|原件)库/i
                          const MAIN_SOURCE_EDIT_RE = /章节|正文|节点|修订|表格|\.xlsx|SVG|矢量图|流程图|架构图|拓扑图|表单|填表|封面|原位修改|批量修订/i
                          const entryBlob = (e: ConfirmEntry): string => [
                            e.act.confirmSummary,
                            e.act.confirmPreview,
                            e.act.label,
                            e.titleText,
                            ...e.details,
                          ].filter(Boolean).join('\n')
                          const isDeliverableOrAssemble = (e: ConfirmEntry): boolean => (
                            e.followAct?.kind === 'open_deliverable'
                            || e.followAct?.kind === 'open_manager'
                            || (e.followAct?.kind === 'open_view' && (
                              e.followAct.view === 'assemble'
                              || e.followAct.view === 'assemble_history'
                              || e.followAct.view === 'deliverables'
                            ))
                            || DELIVERABLE_OR_ASSEMBLE_RE.test(entryBlob(e))
                          )
                          const isMainSourceEdit = (e: ConfirmEntry): boolean => (
                            !isDeliverableOrAssemble(e) && (
                              e.followAct?.kind === 'open_unit'
                              || e.followAct?.kind === 'open_xlsx'
                              || MAIN_SOURCE_EDIT_RE.test(entryBlob(e))
                            )
                          )
                          if (confirmedEntries.some(isMainSourceEdit) && !confirmedEntries.some(isDeliverableOrAssemble)) {
                            els.push(
                              h('div', { key: 'opt-next-' + msgKey, className: 'sw-im-opt-next', role: 'group', 'aria-label': '可选下一步' },
                                h('span', { className: 'sw-im-opt-next-lbl' }, '可选：'),
                                hasProjectDeliverables
                                  ? h('button', {
                                    type: 'button',
                                    className: 'sw-im-opt-btn',
                                    disabled: sending,
                                    title: '按需同步已确认的正文与数据修改到项目配套材料（不点击零 Token 消耗）',
                                    onClick: () => { void handleSend('请将刚才已确认的正文与数据修改同步更新到项目配套材料中。') },
                                  }, '↻ 同步到配套材料')
                                  : null,
                                h('button', {
                                  type: 'button',
                                  className: 'sw-im-opt-btn',
                                  title: '直接打开本地合稿预览界面导出 Word/PDF（零 Token 消耗）',
                                  onClick: () => {
                                    triggerUiAction({
                                      kind: 'open_view',
                                      view: 'assemble',
                                      project: props.dir,
                                      label: '打开合稿预览',
                                    })
                                  },
                                }, '合稿预览 / 出稿'),
                              ),
                            )
                          }
                        }
                      }

                      if (els.length === 0) return null
                      return h('div', { className: 'sw-im-uiacts', role: 'group', 'aria-label': '快捷操作' }, ...els)
                    }
                    if (block.kind === 'assistant' && isAckBlockHidden(blockIdx)) {
                      return null
                    }
                    const precedingFollowKeys = collectPrecedingReceiptFollowKeys(renderedBlocks, blockIdx, confirmLocalMap)
                    if (block.kind === 'process_only') {
                      const uiActionsNode = renderUiActions(block.uiActions, block.process.key, precedingFollowKeys)
                      const canMergeLiveIntoTailProc = candidateMergeLiveTail
                        && blockIdx === renderedBlocks.length - 1
                        && activeTailProc != null
                        && block.process.key === activeTailProc.key
                        && uiActionsNode == null
                      if (canMergeLiveIntoTailProc) {
                        mergedLiveIntoTailProc = true
                      }
                      return h('div', { key: block.process.key, 'data-im-block-key': bKey, className: 'sw-im-msg is-ai' + searchHitCls },
                        renderProcessBar(block.process, undefined, canMergeLiveIntoTailProc ? livePhaseText : undefined),
                        uiActionsNode,
                      )
                    }
                    const m = block.msg
                    const isStreamingLiveMsg = m.id === 'im-streaming-live'
                    const nextBlock = blockIdx + 1 < renderedBlocks.length ? renderedBlocks[blockIdx + 1] : null
                    const nextNextBlock = blockIdx + 2 < renderedBlocks.length ? renderedBlocks[blockIdx + 2] : null
                    const isPrecedingAutoReceipt = nextBlock != null
                      && nextBlock.kind === 'user'
                      && (!Array.isArray(nextBlock.msg.attachments) || nextBlock.msg.attachments.length === 0)
                      && isConfirmReceiptUserText(nextBlock.msg.text)
                      && nextNextBlock != null
                      && nextNextBlock.kind !== 'user'
                      && !isAckBlockHidden(blockIdx + 2)
                    const mergeThinkingIntoProcess = block.process != null && !isStreamingLiveMsg
                    const showSavePicker = !isStreamingLiveMsg && !isPrecedingAutoReceipt && !isHomeDir && saveTargetMsgId === m.id
                    return h('div', { key: m.id, 'data-im-block-key': bKey, className: 'sw-im-msg is-ai' + searchHitCls },
                      block.process != null ? renderProcessBar(block.process, mergeThinkingIntoProcess ? m.thinking : undefined) : null,
                      mergeThinkingIntoProcess ? null : renderThinkingBlock(m.thinking, 'think-' + m.id),
                      m.text !== ''
                        ? h('div', { className: 'sw-im-aibody' },
                          h(ArtPreview, { text: m.text, dir: isGlobalActive ? '' : props.dir }),
                        )
                        : null,
                      renderUiActions(m.uiActions, m.id, precedingFollowKeys),
                      !isStreamingLiveMsg && !isPrecedingAutoReceipt && m.text !== ''
                        ? h('div', { className: 'sw-im-ai-acts' },
                          h('button', {
                            type: 'button',
                            className: 'sw-im-ai-act',
                            onClick: () => {
                              void copyPlainText(m.text).then((ok) => props.toast(ok ? '已复制回复' : '复制失败'))
                            },
                          }, '复制'),
                          !isHomeDir && props.nodes.length > 0
                            ? h('button', {
                              type: 'button',
                              className: 'sw-im-ai-act',
                              onClick: () => {
                                if (detail.kind === 'unit' && detail.unitId != null) {
                                  void saveReplyToUnitNote(detail.unitId, m.text)
                                } else {
                                  setSaveTargetUnitId((cur) => cur || props.selectedUnitId || (props.nodes[0]?.id ?? ''))
                                  setSaveTargetMsgId((cur) => (cur === m.id ? '' : m.id))
                                }
                              },
                            }, '存入节点补充')
                            : null,
                          typeof m.model === 'string' && m.model.trim() !== ''
                            ? (() => {
                              const rawModelId = m.model.trim()
                              const matched = modelCatalog != null && Array.isArray(modelCatalog.models)
                                ? modelCatalog.models.find((item: { id?: string; name?: string }) => item.id === rawModelId)
                                : null
                              const displayModel = matched != null && typeof matched.name === 'string' && matched.name.trim() !== ''
                                ? matched.name.trim()
                                : rawModelId
                              return h('span', {
                                className: 'sw-im-ai-model',
                                title: rawModelId,
                              }, '· ' + displayModel)
                            })()
                            : null,
                        )
                        : null,
                      showSavePicker
                        ? h('div', { className: 'sw-im-savepop' },
                          h('span', null, '目标节点'),
                          h(UiSelectMenu, {
                            menuClassName: 'sw-im-uisel-menu',
                            style: { height: '24px', minHeight: '24px', maxWidth: '220px', fontSize: '12px' },
                            ariaLabel: '选择存入的目标节点',
                            value: saveTargetUnitId,
                            searchable: props.nodes.length > 8,
                            searchPlaceholder: '搜索目标节点…',
                            options: props.nodes.map((node) => ({ value: node.id, label: node.title })),
                            onChange: (v: string) => setSaveTargetUnitId(v),
                          }),
                          h('button', {
                            type: 'button',
                            className: 'sw-im-savepop-btn',
                            disabled: savingNote || saveTargetUnitId === '',
                            onClick: () => { void saveReplyToUnitNote(saveTargetUnitId, m.text) },
                          }, savingNote ? '写入中…' : '确认存入'),
                          h('button', {
                            type: 'button',
                            className: 'sw-im-savepop-cancel',
                            onClick: () => setSaveTargetMsgId(''),
                          }, '取消'),
                        )
                        : null,
                    )
                    })
                    return [
                      ...prefix,
                      ...blockNodes,
                      detail.diagCard != null
                    ? (() => {
                      const dc = detail.diagCard!
                      const isCrit = dc.severity === 'critical' || dc.shouldAbort === true || dc.category === 'sandbox'
                      const isWarn = !isCrit && (dc.severity === 'warning' || dc.category === 'scope_config')
                      const toneCls = isCrit ? ' is-crit' : (isWarn ? ' is-warn' : ' is-info')
                      const showRerun = detail.kind === 'unit' && detail.unitId != null && (isCrit || detail.status === 'blocked')
                      return h('div', { key: 'diag-' + dc.code, className: 'sw-im-alertbar' + toneCls },
                        h('div', { className: 'sw-im-alert-hd' },
                          h('span', { className: 'sw-im-alert-dot', 'aria-hidden': 'true' }),
                          h('span', { className: 'sw-im-alert-sum', title: dc.oneLine || dc.summary }, dc.summary || dc.oneLine),
                          h('div', { className: 'sw-im-alert-acts' },
                            h('button', {
                              type: 'button',
                              className: 'sw-im-alert-btn',
                              'aria-expanded': diagExpanded,
                              onClick: () => {
                                const willExpand = !diagExpanded
                                setDiagExpanded((v) => !v)
                                if (willExpand) {
                                  const scrollNow = (): void => {
                                    const stream = streamRef?.current
                                    if (stream == null) return
                                    const bar = typeof stream.querySelector === 'function'
                                      ? (stream.querySelector('.sw-im-alertbar') as HTMLElement | null)
                                      : null
                                    if (bar != null && typeof bar.scrollIntoView === 'function') {
                                      bar.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
                                    } else if (typeof stream.scrollHeight === 'number') {
                                      stream.scrollTop = stream.scrollHeight
                                    }
                                  }
                                  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scrollNow)
                                  else setTimeout(scrollNow, 0)
                                }
                              },
                            }, diagExpanded ? '收起 ▴' : '详情 ▾'),
                            h('button', {
                              type: 'button',
                              className: 'sw-im-alert-btn',
                              onClick: () => {
                                void copyPlainText(dc.markdown).then((ok) => props.toast(ok ? '已复制脱敏诊断摘要' : '复制失败'))
                              },
                            }, '复制'),
                            showRerun
                              ? h('button', {
                                type: 'button',
                                className: 'sw-im-alert-btn is-danger',
                                onClick: () => { void clearAlertAndRerun(detail.unitId!) },
                              }, '重跑')
                              : null,
                            !isCrit
                              ? h('button', {
                                type: 'button',
                                className: 'sw-im-alert-btn',
                                title: '已知悉并关闭此条提示',
                                onClick: () => {
                                  void dismissDiagAlert({
                                    threadId: detail.threadId,
                                    unitId: detail.unitId,
                                    sessionId: detail.sessionId,
                                    code: dc.code,
                                    at: dc.at,
                                  })
                                },
                              }, '关闭')
                              : null,
                          ),
                        ),
                        diagExpanded
                          ? h('div', { className: 'sw-im-alert-body' },
                            h('div', { className: 'sw-im-aibody' },
                              h(ArtPreview, { text: dc.markdown, dir: props.dir }),
                            ),
                          )
                          : null,
                      )
                    })()
                    : null,
                  isStreamRunning && !mergedLiveIntoTailProc
                    ? (() => {
                      const liveRecentTools: ImToolSummaryView[] = Array.isArray(detail.liveProgress?.recentTools)
                        ? detail.liveProgress!.recentTools!
                        : []
                      const safeExpandedMap = expandedProcKeys ?? {}
                      if (activeTailProc != null) {
                        const tailKey = activeTailProc.key
                        const tailExpanded = safeExpandedMap[tailKey] === true
                        return h('button', {
                          key: 'im-thinking',
                          type: 'button',
                          className: 'sw-im-thinking is-clickable is-inline' + (tailExpanded ? ' is-open' : ''),
                          'aria-live': 'polite',
                          'aria-expanded': tailExpanded,
                          title: tailExpanded ? '点击收起当前执行过程' : '点击展开并定位当前执行过程',
                          onClick: () => {
                            const willExpand = safeExpandedMap[tailKey] !== true
                            setExpandedProcKeys((prev) => ({ ...prev, [tailKey]: !prev[tailKey] }))
                            if (willExpand) {
                              const scrollToProc = (): void => {
                                const stream = streamRef?.current
                                if (stream == null || typeof stream.querySelectorAll !== 'function') return
                                const nodes = stream.querySelectorAll('.sw-im-proc')
                                let target: HTMLElement | null = null
                                for (let i = 0; i < nodes.length; i += 1) {
                                  const el = nodes[i] as HTMLElement
                                  if (typeof el.getAttribute === 'function' && el.getAttribute('data-proc-key') === tailKey) {
                                    target = el
                                    break
                                  }
                                }
                                if (target != null && typeof target.scrollIntoView === 'function') {
                                  target.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
                                }
                              }
                              if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scrollToProc)
                              else setTimeout(scrollToProc, 0)
                            }
                          },
                        },
                          h('span', { className: 'sw-im-thinking-dot', 'aria-hidden': 'true' }),
                          h('span', { className: 'sw-im-thinking-txt' }, livePhaseText),
                          h('span', { className: 'sw-im-thinking-tog' }, tailExpanded ? '收起过程 ▴' : '展开过程 ▾'),
                        )
                      }
                      if (liveRecentTools.length > 0) {
                        const liveExpanded = safeExpandedMap.__live__ === true
                        const labelOfTool = typeof doneLabelOfImTool === 'function'
                          ? doneLabelOfImTool
                          : ((t: ImToolSummaryView) => t.doneLabel || t.phase || t.name || '调用工具')
                        return h('div', {
                          key: 'im-thinking',
                          className: 'sw-im-thinking-card' + (liveExpanded ? ' is-open' : ''),
                        },
                          h('button', {
                            type: 'button',
                            className: 'sw-im-thinking is-clickable' + (liveExpanded ? ' is-open' : ''),
                            'aria-live': 'polite',
                            'aria-expanded': liveExpanded,
                            title: liveExpanded ? '点击收起实时工具步骤' : '点击展开查看实时执行步骤',
                            onClick: () => {
                              const willExpand = safeExpandedMap.__live__ !== true
                              setExpandedProcKeys((prev) => ({ ...prev, __live__: !prev.__live__ }))
                              if (willExpand) {
                                const scrollToLive = (): void => {
                                  const stream = streamRef?.current
                                  if (stream == null) return
                                  const card = typeof stream.querySelector === 'function'
                                    ? (stream.querySelector('.sw-im-thinking-card') as HTMLElement | null)
                                    : null
                                  if (card != null && typeof card.scrollIntoView === 'function') {
                                    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
                                  } else if (typeof stream.scrollHeight === 'number') {
                                    stream.scrollTop = stream.scrollHeight
                                  }
                                }
                                if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scrollToLive)
                                else setTimeout(scrollToLive, 0)
                              }
                            },
                          },
                            h('span', { className: 'sw-im-thinking-dot', 'aria-hidden': 'true' }),
                            h('span', { className: 'sw-im-thinking-txt' }, livePhaseText),
                            h('span', { className: 'sw-im-thinking-tog' }, liveExpanded ? '收起 ▴' : `展开 (${liveRecentTools.length}) ▾`),
                          ),
                          liveExpanded
                            ? h('div', { className: 'sw-im-proc-body' },
                              h('div', { className: 'sw-im-proc-tools' },
                                ...liveRecentTools.map((t, tIdx) => {
                                  const lbl = labelOfTool(t)
                                  const isErr = t.ok === false
                                  const targetText = typeof t.target === 'string' ? t.target.trim() : ''
                                  const briefText = typeof t.brief === 'string' ? t.brief.trim() : ''
                                  const pillTitle = isErr && briefText !== ''
                                    ? `${t.name || lbl}${targetText !== '' ? `(${targetText})` : ''}（失败：${briefText}）`
                                    : `${t.name || lbl}${targetText !== '' ? `(${targetText})` : ''}（${isErr ? '失败' : '成功'}）`
                                  return h('span', {
                                    key: (t.callId || t.name || 'live-tool') + '-' + String(tIdx),
                                    className: 'sw-im-proc-tool' + (isErr ? ' is-err' : ''),
                                    title: pillTitle,
                                  },
                                    h('span', { className: 'sw-im-proc-mark', 'aria-hidden': 'true' }, isErr ? '✗' : '✓'),
                                    h('span', null, lbl),
                                    targetText !== '' && !lbl.includes(targetText)
                                      ? h('span', { className: 'sw-im-proc-brief' }, targetText)
                                      : null,
                                    isErr && briefText !== '' && briefText !== targetText
                                      ? h('span', { className: 'sw-im-proc-brief' }, briefText)
                                      : null,
                                  )
                                }),
                              ),
                            )
                            : null,
                        )
                      }
                      return h('div', { key: 'im-thinking', className: 'sw-im-thinking', role: 'status', 'aria-live': 'polite' },
                        h('span', { className: 'sw-im-thinking-dot', 'aria-hidden': 'true' }),
                        h('span', { className: 'sw-im-thinking-txt' }, livePhaseText),
                      )
                    })()
                    : null,
                  ((detail.lastError != null && detail.lastError !== '') || streamError !== '')
                    ? renderImErrorCard(
                      detail.lastError != null && detail.lastError !== '' ? detail.lastError : streamError,
                      {
                        key: 'im-err',
                        canNewSession: detail.kind === 'idea',
                        onNewSession: () => { void createNewIdea('已新建干净会话') },
                        model: (detail.model ?? activeThread?.model ?? selModel) || undefined,
                        contextTokens: metrics?.contextTokens,
                      },
                    )
                    : null,
                    ]
                  })(),
        ),

        /* DSH 原生同款一体化圆角输入区 */
        h('div', { className: 'sw-im-comp-wrap' },
          h('div', {
            className: 'sw-im-comp' + (dragOver ? ' is-dragover' : ''),
            onDragOver: isReviewView ? undefined : handleCompDragOver,
            onDragLeave: isReviewView ? undefined : handleCompDragLeave,
            onDrop: isReviewView ? undefined : handleCompDrop,
          },
            stagedFiles.length > 0
              ? h('div', { className: 'sw-im-staged' },
                ...stagedFiles.map((fname) => {
                  const cleanName = (fname.startsWith('_orig/') ? imOrigNameByRef.get(fname) : undefined) || displayAttachFileName(fname) || fname
                  const badge = getAttachFileBadge(cleanName)
                  const isImg = isPreviewableImageExt(cleanName)
                  const bytes = stagedBytesRef.current.get(fname)
                  const sizeStr = fmtAttachBytes(bytes)
                  const pillTitle = `${cleanName}${sizeStr !== '' ? `（${sizeStr}）` : ''} · ${isImg ? '点击预览图片' : '点击打开核对'}`
                  return h('span', { key: fname, className: 'sw-im-pill', title: pillTitle },
                    h('button', {
                      type: 'button',
                      className: 'sw-im-pill-body',
                      title: pillTitle,
                      onClick: () => handleAttachmentPrimaryClick({
                        name: cleanName,
                        ...(fname.startsWith('_orig/') || (!isHomeDir && !isGlobalActive) ? { ref: fname } : {}),
                        ...(bytes != null && bytes > 0 ? { bytes } : {}),
                      }),
                    },
                      h('span', { className: 'sw-im-fbadge is-mini ' + badge.cls, 'aria-hidden': 'true' }, badge.label),
                      h('span', { className: 'sw-im-pill-n' }, cleanName),
                    ),
                    h('button', {
                      type: 'button',
                      className: 'sw-im-pill-x',
                      title: '移除附件',
                      'aria-label': '移除附件 ' + cleanName,
                      onClick: (e: { stopPropagation?: () => void }) => {
                        e.stopPropagation?.()
                        removeStagedFile(fname)
                      },
                    }, '×'),
                  )
                }),
              )
              : null,
            h('textarea', {
              ref: taRef,
              className: 'sw-im-ta',
              rows: 1,
              value: draft,
              disabled: isReviewView || sending,
              placeholder: isReviewView
                ? '当前正在查看 AI 审查记录，点击右上角「写作」可切换至本节对话'
                : (isHomeDir || isGlobalActive)
                  ? '输入想法或指令，例如「帮我新建一个方案项目」（Enter 发送，Shift+Enter 换行）'
                  : detail?.mode === 'doing'
                    ? '输入实时纠偏指令（Enter 发送，Shift+Enter 换行，支持粘贴或拖拽附件）'
                    : detail?.mode === 'pending'
                      ? '输入本节补充要求或粘贴/拖拽附件（仅存补充，不自动开工）'
                      : '输入消息（Enter 发送，Shift+Enter 换行，支持粘贴或拖拽附件）',
              onPaste: handlePaste,
              onInput: (e: { target: { value: string; style: { height: string }; scrollHeight?: number } }) => {
                setDraft(e.target.value)
                const el = e.target
                el.style.height = 'auto'
                el.style.height = String(Math.min(el.scrollHeight ?? 24, 140)) + 'px'
              },
              onKeyDown: (e: { key: string; shiftKey?: boolean; isComposing?: boolean; preventDefault?: () => void }) => {
                if (e.key === 'Enter' && !e.shiftKey && e.isComposing !== true) {
                  e.preventDefault?.()
                  if (!showStopBtn) void handleSend()
                }
              },
            }),
            h('div', { className: 'sw-im-comp-bar' },
              h('div', { className: 'sw-im-comp-l' },
                h('button', {
                  ref: plusBtnRef,
                  type: 'button',
                  className: 'sw-im-plus',
                  title: '更多操作（从文件库选取 / 上传文件）',
                  'aria-label': '更多输入操作',
                  'aria-haspopup': 'menu',
                  'aria-expanded': plusOpen,
                  disabled: isReviewView || uploading,
                  onClick: togglePlusMenu,
                }, '+'),
                h('button', {
                  type: 'button',
                  className: 'sw-im-attach',
                  title: '上传本地附件',
                  'aria-label': '上传本地附件',
                  disabled: isReviewView || uploading,
                  onClick: () => fileInputRef.current?.click(),
                }, imSvg(['M13 7.5L7.3 13.2a3.2 3.2 0 0 1-4.5-4.5l6.2-6.2a2.1 2.1 0 0 1 3 3L6.2 11.3a1.1 1.1 0 0 1-1.5-1.5l5.4-5.4'], 13)),
                h('input', {
                  ref: fileInputRef,
                  type: 'file',
                  multiple: true,
                  style: { display: 'none' },
                  onChange: (e: { target: { files?: FileList | null; value: string } }) => {
                    const list = e.target.files != null ? Array.from(e.target.files) : []
                    e.target.value = ''
                    if (list.length > 0) void stageUploadFiles(list)
                  },
                }),
                h(ModelEffortPicker, {
                  provider: selProvider,
                  model: selModel,
                  effort: selEffort,
                  catalog: modelCatalog,
                  loading: modelCatalogLoading,
                  borderless: true,
                  disabled: isReviewView || sending,
                  ariaLabel: '会话模型与推理等级',
                  onChange: handleModelPickerChange,
                }),
              ),
              showStopBtn
                ? h('button', {
                  type: 'button',
                  className: 'sw-im-stop',
                  disabled: aborting,
                  title: aborting ? '正在停止…' : '停止生成',
                  'aria-label': '停止生成',
                  onClick: () => { void handleAbort() },
                }, '■')
                : h('button', {
                  type: 'button',
                  className: 'sw-im-send',
                  disabled: !canSend,
                  title: sending ? '发送中…' : `${sendActionLabel}（Enter）`,
                  'aria-label': sendActionLabel,
                  onClick: () => { void handleSend() },
                }, '↑'),
            ),
          ),
        ),

        /* 输入框正下方极简居中单行状态栏（无数据时自动隐藏不占位） */
        hasAnyMetric
          ? h('div', { className: 'sw-im-metrics' },
            showTurnStep
              ? h('span', {
                className: 'sw-im-metric',
                title: formatImSpeedMetricTitle(metrics!),
              },
                imSvg(['M2.5 8h2.5l1.8-4.5 2.4 9 1.8-4.5h2.5'], 13),
                `${metrics!.turns} 轮 ${metrics!.steps} 步` + (metrics!.tokPerSec > 0 ? ` · ${metrics!.tokPerSec} tok/s` : ''),
              )
              : null,
            showTokens
              ? h('span', {
                className: 'sw-im-metric sw-im-metric-tok',
                title: formatImTokenMetricTitle(metrics!),
              },
                imSvg(['M8 2.5a5.5 5.5 0 1 0 5.5 5.5', 'M8 2.5V8h5.5'], 13),
                formatImTokenMetricLabel(metrics!),
              )
              : null,
            showHighContextHint
              ? h('button', {
                type: 'button',
                className: 'sw-im-ctx-btn',
                title: '当前对话上下文较长，点击新建一条干净会话',
                onClick: () => { void createNewIdea('已新建干净会话') },
              }, '上下文较长 · 新建会话')
              : null,
            showUnitMat && detail?.unitId != null
              ? h('button', {
                type: 'button',
                className: 'sw-im-metric-btn',
                title: '点击从文件库选取参考文件',
                onClick: () => { void (openOriginalsQuickPicker ?? openLibraryQuickPicker)?.() },
              },
                imSvg(['M13 7.5L7.3 13.2a3.2 3.2 0 0 1-4.5-4.5l6.2-6.2a2.1 2.1 0 0 1 3 3L6.2 11.3a1.1 1.1 0 0 1-1.5-1.5l5.4-5.4'], 13),
                `文件 ${detail.attachmentsCount ?? 0} · 补充 ${detail.notesCount ?? 0}`,
              )
              : null,
          )
          : null,
      ),
    ),
    plusPortal,
    libPortal ?? null,
    origPortal,
    imgLightboxPortal,
    toolOutputPortal,
  )
}
