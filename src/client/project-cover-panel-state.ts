/**
 * 项目「文档封面」面板顶栏交互状态纯函数（零外部依赖，便于客户端与原生单测共同复用）。
 */
export interface CoverPanelControlsInput {
  hasStaged: boolean
  applying: boolean
  previewBusy: boolean
  warningCount: number
}

export interface CoverPanelControlsState {
  showInlineApplyCancel: boolean
  applyDisabled: boolean
  cancelDisabled: boolean
  applyLabel: string
  showWarnPill: boolean
  warnPillLabel: string
}

export function resolveCoverPanelControlsState(
  input: CoverPanelControlsInput,
): CoverPanelControlsState {
  const count = Number.isFinite(input.warningCount) && input.warningCount > 0
    ? Math.floor(input.warningCount)
    : 0
  return {
    showInlineApplyCancel: input.hasStaged === true,
    applyDisabled: input.applying === true || input.previewBusy === true,
    cancelDisabled: input.applying === true,
    applyLabel: input.applying === true ? '应用中…' : '应用',
    showWarnPill: count > 0,
    warnPillLabel: count > 0 ? '⚠ ' + String(count) + ' 项提示' : '',
  }
}
