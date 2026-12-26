/**
 * 项目专属格式编辑模式纯辅助与视图块（零 React Hook）：
 * 供 `FormatLibraryModal(mode='project')` 复用，负责：
 *  1. 项目草稿与基准格式的预览合并（避免 `draft.id === base.id` 短路）；
 *  2. 差异模块提取与 `POST /assemble/format` 保存负载构造；
 *  3. 项目模式左栏（项目定制状态卡、恢复继承、另存为全局预设、基准模板切换、切全局库入口）与内联弹窗视图。
 */
import { createElement as h } from 'react'
import {
  diffFormatOverrides,
  FORMAT_SECTION_LABELS,
  resolveEffectiveFormat,
  type FormatSectionKey,
} from '../formatmerge.js'
import type { DocFormatMeta, DocFormatRecord, ProjectCustomFormatPatch } from '../formatlib.js'
import { UiIcon } from './ui-shared.js'

export interface ProjectFormatApiResponse {
  ok?: boolean
  projectFormatId?: string | null
  scenarioFormatId?: string | null
  effectiveFormatId?: string
  effectiveFormatName?: string
  baseFormat?: DocFormatRecord
  effectiveFormat?: DocFormatRecord
  resolvedHeaderText?: string
  hasHeaderOverride?: boolean
  hasCustomOverrides?: boolean
  customSections?: FormatSectionKey[]
  error?: string
}

/** 将项目编辑草稿（携带 `overrides` 勾选集合）叠加到项目基准格式上，供实时 A4 预览与保存使用 */
export function resolveProjectDraftPreview(
  draft: DocFormatRecord | null,
  baseFormat: DocFormatRecord | null,
): DocFormatRecord | null {
  if (draft == null) return null
  if (baseFormat == null) return draft
  const merged = resolveEffectiveFormat({ ...draft, id: '__project_draft__' }, baseFormat)
  return { ...merged, id: draft.id, name: draft.name }
}

/** 根据项目生效草稿与基准格式计算差异，构造 `POST /assemble/format` 负载（绝不污染全局格式库） */
export function buildProjectSavePayload(
  projectDir: string,
  effectiveDraft: DocFormatRecord,
  baseFormat: DocFormatRecord,
): {
  dialog: string
  resetOverrides?: boolean
  header?: DocFormatRecord['header'] | null
  footer?: DocFormatRecord['footer'] | null
  custom?: ProjectCustomFormatPatch | null
} {
  const diff = new Set<FormatSectionKey>(diffFormatOverrides(effectiveDraft, baseFormat))
  if (diff.size === 0) {
    return { dialog: projectDir, resetOverrides: true }
  }
  const custom: ProjectCustomFormatPatch = {
    page: diff.has('page') ? { ...effectiveDraft.page, margins: { ...effectiveDraft.page.margins } } : null,
    body: diff.has('body') ? { ...effectiveDraft.body } : null,
    headings: diff.has('headings') ? effectiveDraft.headings.map((x) => ({ ...x })) : null,
    headingNumbering: diff.has('headings') ? effectiveDraft.headingNumbering : null,
    table: diff.has('table') ? { ...effectiveDraft.table } : null,
    image: diff.has('media')
      ? {
        ...effectiveDraft.image,
        ...(Array.isArray(effectiveDraft.image.pageRules)
          ? { pageRules: effectiveDraft.image.pageRules.map((r) => ({ ...r })) }
          : {}),
      }
      : null,
    figureCaption: diff.has('media') ? { ...effectiveDraft.figureCaption } : null,
    tableCaption: diff.has('media') ? { ...effectiveDraft.tableCaption } : null,
    toc: diff.has('toc') || diff.has('hf') ? { ...effectiveDraft.toc } : null,
  }
  return {
    dialog: projectDir,
    header: diff.has('hf') ? { ...effectiveDraft.header } : null,
    footer: diff.has('hf') ? { ...effectiveDraft.footer } : null,
    custom,
  }
}

export function renderProjectLeftSidebar(ctx: {
  leftRef: { current: HTMLDivElement | null }
  projectName?: string
  baseFormat: DocFormatRecord | null
  activeCustomSections: FormatSectionKey[]
  items: DocFormatMeta[]
  busy: boolean
  dirty: boolean
  isMobile: boolean
  hideTopBar?: boolean
  onResetAll: () => void
  onOpenSaveGlobal: () => void
  onSwitchToLibrary: () => void
  onSelectBaseFormat: (formatId: string) => void
  onSelectMobileParams: () => void
}): unknown {
  const {
    leftRef,
    projectName,
    baseFormat,
    activeCustomSections,
    items,
    busy,
    dirty,
    isMobile,
    onResetAll,
    onOpenSaveGlobal,
    onSwitchToLibrary,
    onSelectBaseFormat,
    onSelectMobileParams,
  } = ctx
  const hasCustom = activeCustomSections.length > 0
  const innerEl = h('div', { style: { flex: 1, overflowY: 'auto', padding: '8px', display: 'flex', flexDirection: 'column', gap: '8px' } },
    h('div', { className: 'sw-fmt-projcard' },
        h('div', { className: 'sw-fmt-projcard-hd' },
          h('span', { className: 'sw-fmt-projcard-t' }, '本项目专属'),
          hasCustom
            ? h('span', { className: 'sw-badge sw-badge-cur sw-fmt-projcard-badge' }, `已定制 ${activeCustomSections.length} 项`)
            : h('span', { className: 'sw-badge sw-fmt-projcard-badge' }, '沿用基准'),
        ),
        projectName
          ? h('div', { className: 'sw-fmt-projcard-name', title: projectName }, projectName)
          : null,
        h('div', { className: 'sw-fmt-projcard-meta' },
          h('div', { className: 'sw-fmt-projcard-base', title: `当前基准：${baseFormat?.name ?? '默认格式'}` },
            `基准：${baseFormat?.name ?? '默认格式'}`,
          ),
          h('div', { className: 'sw-fmt-projcard-sub' }, '仅影响本项目 · 不改全局库'),
        ),
        hasCustom
          ? h('div', { className: 'sw-fmt-projcard-pills' },
            ...activeCustomSections.map((sec) =>
              h('span', { key: sec, className: 'sw-fmt-ovr-tag sw-fmt-projcard-pill' }, FORMAT_SECTION_LABELS[sec]),
            ),
          )
          : null,
        h('div', { className: 'sw-fmt-projcard-acts' },
          h('button', {
            type: 'button',
            className: 'sw-fmt-act sw-fmt-proj-btn',
            disabled: busy || baseFormat == null,
            title: '将当前项目生效的排版参数保存为一套新的全局格式预设，供其他项目复用',
            onClick: onOpenSaveGlobal,
          }, h(UiIcon, { name: 'plus' }), '另存为全局格式'),
          h('button', {
            type: 'button',
            className: 'sw-fmt-act sw-fmt-proj-btn',
            disabled: busy || (!hasCustom && !dirty),
            title: '清空本项目全部专属定制，恢复完全继承基准格式',
            onClick: onResetAll,
          }, '恢复继承基准'),
        ),
      ),
      h('div', { className: 'sw-fmt-proj-sec' },
        h('span', null, '切换基准格式'),
        h('span', { className: 'sw-fmt-proj-sec-cnt' }, `${items.length} 套`),
      ),
      ...items.map((it) => {
        const isCurrentBase = it.id === baseFormat?.id
        return h('div', {
          key: it.id,
          className: 'sw-fmt-row' + (isCurrentBase ? ' on' : ''),
          onClick: () => {
            if (isCurrentBase) {
              if (isMobile) onSelectMobileParams()
            } else {
              onSelectBaseFormat(it.id)
            }
          },
        },
          h('div', { className: 'sw-fmt-row-top' },
            h('span', { className: 'sw-fmt-rt', title: it.name }, it.name),
            isCurrentBase
              ? h('span', { className: 'sw-badge sw-badge-cur sw-fmt-projcard-badge' }, '当前基准')
              : it.isDefault
                ? h('span', { className: 'sw-badge sw-fmt-projcard-badge' }, '全局默认')
                : null,
          ),
          h('div', { className: 'sw-fmt-row-sub' },
            `${it.pageSize} ${it.orientation === 'landscape' ? '横向' : '纵向'}`,
          ),
        )
      }),
    )
  if (ctx.hideTopBar === true) return innerEl
  return h('div', {
    ref: leftRef,
    className: 'sw-fmt-left sw-fmt-proj-left',
    style: { borderRight: '1px solid var(--border, #e5e7eb)', display: 'flex', flexDirection: 'column', minHeight: 0 },
  },
    h('div', { className: 'sw-fmt-left-top' },
      h('button', {
        type: 'button',
        className: 'sw-btn sw-fmt-createbtn',
        disabled: busy,
        title: '原地切换到全局格式库管理（不退回首页）',
        onClick: onSwitchToLibrary,
      }, '管理全局格式库 →'),
    ),
    innerEl,
  )
}

export function renderSaveAsGlobalPanel(ctx: {
  open: boolean
  name: string
  busy: boolean
  inputStyle: Record<string, unknown>
  labelStyle: Record<string, unknown>
  onNameChange: (v: string) => void
  onCancel: () => void
  onSubmit: () => void
}): unknown {
  if (!ctx.open) return null
  return h('div', { className: 'sw-fmt-creator' },
    h('div', { className: 'sw-fmt-creator-h' },
      h('span', { style: { fontWeight: 600, fontSize: '12.5px' } }, '另存为全局格式预设'),
      h('button', { type: 'button', className: 'sw-x', 'aria-label': '关闭另存为面板', onClick: ctx.onCancel }, '×'),
    ),
    h('div', { className: 'sw-fmt-creator-b' },
      h('label', { style: ctx.labelStyle }, '新全局格式名称',
        h('input', {
          autoFocus: true,
          style: ctx.inputStyle,
          value: ctx.name,
          placeholder: '如：集团专项汇报版式',
          onChange: (e: Event) => ctx.onNameChange((e.target as HTMLInputElement).value),
          onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter') ctx.onSubmit() },
        }),
      ),
      h('div', { style: { fontSize: '11.5px', color: 'var(--sw-mut, #64748b)' } },
        '将把当前项目生效的全部排版参数复制为一套独立全局格式，原基准格式与本项目均不受影响。',
      ),
      h('div', { className: 'sw-fmt-creator-f' },
        h('button', { type: 'button', className: 'sw-mini', disabled: ctx.busy, onClick: ctx.onCancel }, '取消'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: ctx.busy || !ctx.name.trim(),
          onClick: ctx.onSubmit,
        }, ctx.busy ? '保存中…' : '创建全局格式'),
      ),
    ),
  )
}

export function renderProjectResetBanner(ctx: {
  open: boolean
  baseName: string
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}): unknown {
  if (!ctx.open) return null
  return h('div', { className: 'sw-covlib-delbar', role: 'alert', style: { margin: '8px 10px 0' } },
    h('div', null, `确定清空本项目全部专属格式定制，恢复完全继承《${ctx.baseName}》？`),
    h('div', { className: 'sw-covlib-delacts' },
      h('button', { type: 'button', className: 'sw-btn', disabled: ctx.busy, onClick: ctx.onCancel }, '取消'),
      h('button', { type: 'button', className: 'sw-btn danger solid', disabled: ctx.busy, onClick: ctx.onConfirm }, '确认恢复'),
    ),
  )
}
