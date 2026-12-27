/**
 * 全局知识库工作台（KnowledgeBaseModal）与修订对比弹窗（KnowledgeDiffModal）：
 *  - 首页与项目内统一界面规范：
 *      · 左栏完全对齐「节点管理」（.sw-nlm-row / .sw-nlm-tagcats 顶部多标签条 / .sw-nlm-azrail 拼音 A-Z # 索引条）；
 *      · 右栏完全对齐「全局预览 / 编辑生成内容」（严格采用 `[浏览 | 编辑]` 双态 + .sw-ed-ribbon 格式工具栏 + .sw-be-sheets / .sw-be-sheet A4 所见即所得纸面，彻底摒弃源码分栏）；
 *  - 直观的跨项目使用链路（零技术黑话）：
 *      · 项目内打开时：一键切换「设为本项目通用参考」（全项目 AI 写各章节自动参考）与「仅看本项目已用」筛选；
 *      · 首页打开时：内置清晰的三步存用引导卡与原件归档下载。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type {
  KnowledgeItemDetail,
  KnowledgeItemMeta,
  KnowledgeRefStatusView,
  OriginalItemMeta,
  ProjectKnowledgeStatusResponse,
} from '../api.js'
import type { LineDiff } from '../contentlink.js'
import type { DocFormatRecord } from '../formatlib.js'
import {
  RenderedBlockEditor,
  insertBlockAfter,
  replaceBlockSlice,
  type BlockImageUploadTarget,
  type EditableBlock,
} from './blockeditor.js'
import { FORMAT_CHANGED_EVENT, loadEffectiveFormat } from './doc-render.js'
import {
  hasDshmDirectFileShareBridge,
  hasDshmFilePreviewBridge,
  hasDshmReadAloudBridge,
  hasDshmTextShareBridge,
  invokeDshmReadAloud,
  invokeDshmTextShare,
  isMobileOrTabletShareEnv,
  stripMarkdownForSpeech,
} from './dshm-file.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { UnifiedDocRibbon, UnifiedPaperZoomBar, a4PaperClassName, clampPaperZoom, usePaperWheelZoom } from './unified-doc-shell.js'
import { FloatingHoverPill, SplitAddMenuButton, SplitModalAzRail, SplitModalFrame, SplitModalSearchInput, SplitModalWinControls, SplitRowMoreMenu, groupItemsByInitial } from './split-modal-shell.js'
import { UiBadge, UiButton, UiEmptyState, UiFilterPills, UiSegmented } from './ui-primitives.js'
import { UiSelectMenu } from './ui-select-menu.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { API, apiGet, apiPost } from './http.js'
import { isLatestRequest, shouldCommitSaveResult } from './async-request-guard.js'
import {
  KNOWLEDGE_PRESET_TAGS,
  compareKnowledgeItemsByPinyin,
  matchesKnowledgeSearchTerms,
  splitKnowledgeSearchTerms,
} from './knowledge-logic.js'
export {
  KNOWLEDGE_PRESET_TAGS,
  compareKnowledgeItemsByPinyin,
  matchesKnowledgeSearchTerms,
  splitKnowledgeSearchTerms,
}
import { createEmptyMdTable, serializeMdTable, type MdTable } from './mdtable.js'
import { ArtPreview } from './mdview.js'
import {
  CompactTagsRow,
  UNTAGGED_FILTER_KEY,
  UNTAGGED_NODE_GROUP,
  compareTextByPinyin,
} from './node-manager-dialogs.js'
import {
  ImageLightbox,
  InfoHelpButton,
  MdTableModal,
  SW_LIBRARY_MUTATED_EVENT,
  Sheet,
  UiIcon,
  sameList,
  useMobileNarrow,
  type Node as BoardNode,
} from './ui-shared.js'

const CM_PX = 96 / 2.54

function useShortLandscapeViewport(): boolean {
  const check = (): boolean => (
    typeof window !== 'undefined' && window.innerWidth <= 960 && window.innerHeight <= 520
  )
  const [matched, setMatched] = useState<boolean>(check)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onResize = (): void => setMatched(check())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return matched
}

export function kbReadFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : ''
      const comma = res.indexOf(',')
      resolve(comma >= 0 ? res.slice(comma + 1) : res)
    }
    reader.onerror = () => reject(new Error('读取本地文件失败：' + file.name))
    reader.readAsDataURL(file)
  })
}

function kbBroadcastMutated(): void {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(SW_LIBRARY_MUTATED_EVENT))
    }
  } catch { /* ignore */ }
}

function kbProvenanceTextOf(meta: KnowledgeItemMeta, charCount: number): string {
  const words = `${String(charCount)} 字`
  if (meta.sourceType === 'upload') {
    return (meta.rawFileName ? `导入自 ${meta.rawFileName}` : '文档导入') + ' · ' + words
  }
  if (meta.sourceType === 'deposit') {
    const from = [meta.sourceProjectName, meta.sourceUnitTitle].filter((x) => x != null && x !== '').join(' · ')
    return (from !== '' ? `沉淀自「${from}」` : '从项目章节存入') + ' · ' + words
  }
  return '手工编写 · ' + words
}

/* ---------------- 1. 知识条目修订后的非破坏性对比弹窗 ---------------- */

interface KnowledgeDiffPayload {
  ok: true
  id: string
  title: string
  boundSha1: string
  currentSha1: string
  boundText: string
  currentText: string
  hasSnapshotBaseline: boolean
  diff: LineDiff
}

export function KnowledgeDiffModal(props: {
  dir: string
  kbId: string
  unitId?: string
  toast: (s: string) => void
  onSynced: () => void
  onClose: () => void
}): unknown {
  const [data, setData] = useState<KnowledgeDiffPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [syncing, setSyncing] = useState(false)

  useEffect(() => {
    let alive = true
    setLoading(true); setErr('')
    void apiGet<KnowledgeDiffPayload & { error?: string }>(
      `${API}/knowledge/diff?dialog=${encodeURIComponent(props.dir)}&id=${encodeURIComponent(props.kbId)}`,
    ).then((j) => {
      if (!alive) return
      if (j.ok !== true) { setErr(String(j.error ?? '读取修订对比失败')); return }
      setData(j)
    }).catch((e) => {
      if (alive) setErr(e instanceof Error ? e.message : String(e))
    }).finally(() => {
      if (alive) setLoading(false)
    })
    return () => { alive = false }
  }, [props.dir, props.kbId])

  const doSyncVersion = async (): Promise<void> => {
    setSyncing(true)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/knowledge/sync-ref', {
        dialog: props.dir,
        id: props.kbId,
        ...(props.unitId != null ? { unitId: props.unitId } : {}),
      })
      if (j.ok !== true) {
        props.toast(String(j.error ?? '更新失败'))
        return
      }
      kbBroadcastMutated()
      props.toast('已更新本项目引用的知识内容版本')
      props.onSynced()
      props.onClose()
    } catch (e) {
      props.toast('更新失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSyncing(false)
    }
  }

  return h(Sheet, {
    title: '知识库内容更新对比' + (data != null ? ' · ' + data.title : ''),
    className: 'sw-kb-diff-sheet',
    wrapClassName: 'sw-artedit-over',
    onClose: props.onClose,
    headAction: h(InfoHelpButton, {
      title: '知识库内容更新对比说明',
      align: 'right',
      items: [
        data != null
          ? { label: '变更统计', value: `新增 ${String(data.diff.stats.added)} 行 / 删减 ${String(data.diff.stats.removed)} 行` }
          : '正在读取全局知识库更新内容…',
        '确认采用新版只会更新本项目关联的参考资料，不会覆盖已写好的章节正文。',
      ],
    }),
    footer: h('div', { className: 'sw-sheet-f' },
      h('span', { className: 'sw-hint' }, '说明：确认采用新版只会更新本项目关联的参考资料，不会覆盖你已写好的章节正文。'),
      h('span', { className: 'sw-grow' }),
      h('button', { type: 'button', className: 'sw-btn', onClick: props.onClose }, '稍后处理'),
      h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: syncing || loading || data == null,
        onClick: () => { void doSyncVersion() },
      }, syncing ? '更新中…' : '采用最新知识内容'),
    ),
  },
    h('div', { className: 'sw-kb-diff-wrap' },
      loading
        ? h('div', { className: 'sw-dim', style: { padding: '24px', textAlign: 'center' } }, '正在对比新旧内容差异…')
        : err !== ''
          ? h('div', { className: 'sw-err', role: 'alert' }, err)
          : data == null || data.diff.hunks.length === 0
            ? h('div', { className: 'sw-dim', style: { padding: '24px', textAlign: 'center' } }, '当前内容与本项目引用版本一致，无差异行。')
            : data.diff.hunks.map((hk, idx) => h('div', { key: 'hk-' + String(idx), className: 'sw-kb-diff-hunk' },
              h('div', { className: 'sw-kb-diff-hh' },
                `变更段落 #${String(idx + 1)}（原第 ${String(hk.mineStart)} 行 → 新第 ${String(hk.libStart)} 行）`),
              ...[
                ...hk.before.map((text) => ({ op: 'ctx' as const, text })),
                ...hk.mine.map((text) => ({ op: 'del' as const, text })),
                ...hk.lib.map((text) => ({ op: 'add' as const, text })),
                ...hk.after.map((text) => ({ op: 'ctx' as const, text })),
              ].map((ln, li) => h('div', {
                key: 'ln-' + String(li),
                className: 'sw-kb-diff-ln ' + (ln.op === 'add' ? 'add' : ln.op === 'del' ? 'del' : 'ctx'),
              }, (ln.op === 'add' ? '+ ' : ln.op === 'del' ? '- ' : '  ') + ln.text)),
            )),
    ),
  )
}

/* ---------------- 2. 统一标签与分类管理弹窗（当前条打标 + 全局分类管理二合一） ---------------- */

function KnowledgeTagManagerModal(props: {
  items: KnowledgeItemMeta[]
  tagSuggestions: string[]
  currentTitle?: string
  currentTags?: string[]
  currentResetKey?: string
  onChangeCurrentTags?: (next: string[]) => void
  onClose: () => void
  onDone: (opts?: { renamedFrom?: string; renamedTo?: string; deletedTag?: string; tagSuggestions?: string[] }) => Promise<void>
  toast: (s: string) => void
}): unknown {
  const presetSet = useMemo(() => new Set(props.tagSuggestions), [props.tagSuggestions])
  const rows = useMemo(() => {
    const m = new Map<string, number>()
    for (const it of props.items) {
      for (const tg of it.tags ?? []) {
        m.set(tg, (m.get(tg) ?? 0) + 1)
      }
    }
    for (const pt of props.tagSuggestions) {
      if (!m.has(pt)) m.set(pt, 0)
    }
    return [...m.entries()].sort((a, b) => compareTextByPinyin(a[0], b[0]))
  }, [props.items, props.tagSuggestions])
  const allTagEntries = useMemo(
    () => rows.map(([name, count]) => ({ name, count })),
    [rows],
  )
  const hasCurrentItem = props.onChangeCurrentTags != null
  const curTags = props.currentTags ?? []
  const toggleCurrentTag = (tg: string): void => {
    if (props.onChangeCurrentTags == null) return
    props.onChangeCurrentTags(curTags.includes(tg) ? curTags.filter((x) => x !== tg) : [...curTags, tg])
  }

  const [newPresetVal, setNewPresetVal] = useState('')
  const [renamingTag, setRenamingTag] = useState('')
  const [renameVal, setRenameVal] = useState('')
  const [confirmDeleteTag, setConfirmDeleteTag] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const runManage = async (
    action: 'rename' | 'delete' | 'add-preset' | 'remove-preset',
    fromTag: string,
    toTag?: string,
  ): Promise<void> => {
    const cleanFrom = fromTag.trim()
    if (cleanFrom === '') return
    setBusy(true); setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; updatedCount?: number; tagSuggestions?: string[]; error?: string }>(
        API + '/knowledge/tags/manage',
        {
          action,
          fromTag: cleanFrom,
          ...(toTag != null ? { toTag: toTag.trim() } : {}),
        },
      )
      if (j.ok !== true) {
        setErr(String(j.error ?? '操作失败'))
        return
      }
      setRenamingTag('')
      setRenameVal('')
      setConfirmDeleteTag('')
      if (action === 'add-preset') setNewPresetVal('')
      kbBroadcastMutated()
      if (action === 'delete') {
        props.toast(`已彻底移除标签「${cleanFrom}」（更新 ${String(j.updatedCount ?? 0)} 条知识）`)
      } else if (action === 'rename') {
        props.toast(`已将标签「${cleanFrom}」重命名为「${String(toTag ?? '').trim()}」`)
      } else if (action === 'add-preset') {
        props.toast(`已添加快捷分类「${cleanFrom}」`)
      } else {
        props.toast(`已从快捷分类移除「${cleanFrom}」`)
      }
      await props.onDone({
        ...(action === 'delete' ? { deletedTag: cleanFrom } : {}),
        ...(action === 'rename' ? { renamedFrom: cleanFrom, renamedTo: String(toTag ?? '').trim() } : {}),
        ...(Array.isArray(j.tagSuggestions) ? { tagSuggestions: j.tagSuggestions } : {}),
      })
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return h(Sheet, {
    title: hasCurrentItem ? '标签与分类管理' : '知识库分类标签管理',
    wrapClassName: 'sw-asm-over',
    onClose: props.onClose,
    headAction: h(InfoHelpButton, {
      title: '知识库分类标签管理说明',
      align: 'right',
      items: [
        { label: '标签统计', value: `共 ${String(rows.length)} 个标签（含 ${String(props.tagSuggestions.length)} 个快捷分类）` },
        ...(hasCurrentItem ? ['上半区可直接为当前知识增删或快捷点选标签（调整后点主界面「保存」或按 Ctrl+S 生效）。'] : []),
        '支持增删快捷分类、重命名合并与彻底移除。',
      ],
    }),
  },
    h('div', { className: 'sw-kb-tmgr-body' },
      err !== '' ? h('div', { className: 'sw-err', role: 'alert' }, err) : null,
      hasCurrentItem
        ? h('div', { className: 'sw-kb-tmgr-sec is-current' },
          h('div', { className: 'sw-kb-tmgr-sech' },
            h('span', { className: 'sw-kb-tmgr-sect' }, '当前知识'),
            props.currentTitle != null && props.currentTitle.trim() !== ''
              ? h('span', { className: 'sw-kb-tmgr-cur', title: props.currentTitle }, props.currentTitle)
              : null,
            h('span', { className: 'sw-grow' }),
            h('span', { className: 'sw-kb-tmgr-hint' }, '修改后点主界面「保存」生效'),
          ),
          h(CompactTagsRow, {
            value: curTags,
            allTags: allTagEntries,
            onChange: props.onChangeCurrentTags!,
            resetKey: props.currentResetKey,
          }),
          props.tagSuggestions.length > 0
            ? h('div', { className: 'sw-kb-quicktags' },
              h('span', null, '快捷点选：'),
              ...props.tagSuggestions.map((preset) => {
                const has = curTags.includes(preset)
                return h('button', {
                  key: 'cur-preset-' + preset,
                  type: 'button',
                  className: 'sw-kb-qtag is-btn' + (has ? ' on' : ''),
                  onClick: () => toggleCurrentTag(preset),
                }, (has ? '✓ ' : '+ ') + preset)
              }),
            )
            : null,
        )
        : null,
      h('div', { className: 'sw-kb-tmgr-sec' },
        h('div', { className: 'sw-kb-tmgr-sech' },
          h('span', { className: 'sw-kb-tmgr-sect' }, '管理全部分类标签'),
          h('span', { className: 'sw-kb-tmgr-hint' }, `共 ${String(rows.length)} 个`),
        ),
        h('div', { className: 'sw-kb-tmgr-add' },
          h('input', {
            className: 'sw-input',
            value: newPresetVal,
            disabled: busy,
            placeholder: '输入新快捷分类名，如：信创改造标准、安全等保要求…',
            'aria-label': '新增快捷分类',
            onChange: (e: { target: { value: string } }) => setNewPresetVal(e.target.value),
            onKeyDown: (e: { key: string }) => {
              if (e.key === 'Enter' && newPresetVal.trim() !== '') void runManage('add-preset', newPresetVal)
            },
          }),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: busy || newPresetVal.trim() === '',
            onClick: () => { void runManage('add-preset', newPresetVal) },
          }, '+ 新增快捷分类'),
        ),
        rows.length === 0
          ? h('div', { className: 'sw-dim', style: { padding: '14px 0', textAlign: 'center' } }, '当前知识库尚未设置任何分类标签或快捷分类')
          : h('div', { className: 'sw-kb-tmgr-list' },
            ...rows.map(([tag, cnt]) => {
              const isPreset = presetSet.has(tag)
              return h('div', {
                key: 'tm-' + tag,
                className: 'sw-kb-tmgr-row',
              },
                renamingTag === tag
                  ? [
                    h('div', { key: 'rn-info', className: 'sw-kb-tmgr-info' },
                      h('input', {
                        className: 'sw-input sw-kb-tmgr-rin',
                        value: renameVal,
                        autoFocus: true,
                        placeholder: '输入新标签名（同名则自动合并）',
                        onChange: (e: { target: { value: string } }) => setRenameVal(e.target.value),
                        onKeyDown: (e: { key: string }) => {
                          if (e.key === 'Enter' && renameVal.trim() !== '') void runManage('rename', tag, renameVal.trim())
                          if (e.key === 'Escape') setRenamingTag('')
                        },
                      }),
                    ),
                    h('div', { key: 'rn-acts', className: 'sw-kb-tmgr-acts' },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini pri',
                        disabled: busy || renameVal.trim() === '' || renameVal.trim() === tag,
                        onClick: () => { void runManage('rename', tag, renameVal.trim()) },
                      }, '确认'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: busy,
                        onClick: () => setRenamingTag(''),
                      }, '取消'),
                    ),
                  ]
                  : confirmDeleteTag === tag
                    ? [
                      h('div', { key: 'cf-info', className: 'sw-kb-tmgr-info' },
                        h('span', { className: 'sw-kb-tmgr-ask' },
                          `确定移除标签「${tag}」？（从 ${String(cnt)} 条知识${isPreset ? '及快捷分类' : ''}中移除，正文保留）`),
                      ),
                      h('div', { key: 'cf-acts', className: 'sw-kb-tmgr-acts' },
                        h('button', {
                          type: 'button',
                          className: 'sw-mini danger',
                          disabled: busy,
                          onClick: () => { void runManage('delete', tag) },
                        }, '确认移除'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: busy,
                          onClick: () => setConfirmDeleteTag(''),
                        }, '取消'),
                      ),
                    ]
                    : [
                      h('div', { key: 'info', className: 'sw-kb-tmgr-info' },
                        h('span', { className: 'sw-kb-tmgr-name', title: tag }, tag),
                        isPreset ? h('span', { className: 'sw-kb-preset-badge' }, '快捷') : null,
                        h('span', { className: 'sw-kb-tmgr-cnt' }, `${String(cnt)} 条`),
                      ),
                      h('div', { key: 'acts', className: 'sw-kb-tmgr-acts' },
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: busy,
                          title: isPreset ? '仅从快捷点选分类移除，保留已有条目上的该标签' : '加入快捷点选分类',
                          onClick: () => { void runManage(isPreset ? 'remove-preset' : 'add-preset', tag) },
                        }, isPreset ? '移出快捷' : '设为快捷'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: busy,
                          onClick: () => { setConfirmDeleteTag(''); setRenamingTag(tag); setRenameVal(tag) },
                        }, '重命名'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini sw-kb-tmgr-del',
                          disabled: busy,
                          title: '从全部知识条目及快捷分类中彻底移除此标签（知识正文保留）',
                          onClick: () => { setRenamingTag(''); setConfirmDeleteTag(tag) },
                        }, '删除'),
                      ),
                    ],
              )
            }),
          ),
      ),
    ),
  )
}

/* ---------------- 3. 统一全局知识库工作台（支持首页独立管理 + 项目内一键启用通用参考） ---------------- */

export function KnowledgeBaseModal(props: {
  initialKbId?: string
  overSheet?: boolean
  /** 从项目工作台打开时传入当前项目路径与名称，直接在同一界面提供「设为本项目通用参考」与「仅看本项目已用」 */
  projectDir?: string
  projectName?: string
  projectNodes?: BoardNode[]
  projectChapters?: Array<{ id: string; title: string }>
  onProjectBindingChanged?: () => void
  onJumpUnit?: (unitId: string) => void
  onOpenOriginal?: (origId: string) => void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const isMobile = useMobileNarrow(768)
  const isShortLandscape = useShortLandscapeViewport()
  const isCompactMobile = isMobile || isShortLandscape
  const projDir = (props.projectDir ?? '').trim()
  const inProject = projDir !== ''

  const [fullscreen, setFullscreen] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('sw-kb-fullscreen') === '1' } catch { return false }
  })
  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('sw-kb-fullscreen', fullscreen ? '1' : '0') } catch { /* ignore */ }
  }, [fullscreen])
  const isFullscreen = !isCompactMobile && fullscreen
  const initKbId = (props.initialKbId ?? '').trim()
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>(() => (initKbId !== '' && isCompactMobile ? 'detail' : 'list'))
  const inMobileDetail = isCompactMobile && mobilePane === 'detail'
  useMobileBackHandler(inMobileDetail, () => {
    setDetailMenuOpen(false)
    setAskDelete(false)
    setMobilePane('list')
  }, '返回知识列表', MOBILE_BACK_PRIORITY.MODAL_PANE)

  // 全局/项目 Word 排版格式（与全局预览、单节点编辑保持同一套 A4 纸面边距与字体）
  const [docFormat, setDocFormat] = useState<DocFormatRecord | null>(null)
  const [paperZoom, setPaperZoom] = useState<number>(1)
  const paperCanvasRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    let alive = true
    const loadFmt = (force = false): void => {
      void loadEffectiveFormat(projDir, force).then((f) => { if (alive) setDocFormat(f) })
    }
    loadFmt(false)
    const onChanged = (): void => loadFmt(true)
    if (typeof window !== 'undefined') window.addEventListener(FORMAT_CHANGED_EVENT, onChanged)
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(FORMAT_CHANGED_EVENT, onChanged)
    }
  }, [projDir])

  const padStyle = useMemo<Record<string, string | number>>(() => {
    const m = docFormat?.page?.margins
    const mTop = Math.round((m?.top ?? 2.54) * CM_PX)
    const mBot = Math.round((m?.bottom ?? 2.54) * CM_PX)
    const mLeft = Math.round((m?.left ?? 3.17) * CM_PX)
    const mRight = Math.round((m?.right ?? 3.17) * CM_PX)
    return { padding: `${mTop}px ${mRight}px ${mBot}px ${mLeft}px` }
  }, [docFormat])

  // 列表与项目绑定状态
  const [items, setItems] = useState<KnowledgeItemMeta[]>([])
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([])
  const [projStatus, setProjStatus] = useState<ProjectKnowledgeStatusResponse | null>(null)
  const [projBindBusy, setProjBindBusy] = useState(false)
  const [onlyProjUsed, setOnlyProjUsed] = useState(false)
  const [diffTarget, setDiffTarget] = useState<{ kbId: string; unitId?: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [listErr, setListErr] = useState('')

  // 搜索、标签与拼音 A-Z 索引状态
  const [q, setQ] = useState('')
  const [fullTextHits, setFullTextHits] = useState<Record<string, boolean>>({})
  const [tagFilter, setTagFilter] = useState('')
  const [viewMode, setViewMode] = useState<'flat' | 'group'>('flat')
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [activeLetter, setActiveLetter] = useState('')
  const [azHudLetter, setAzHudLetter] = useState('')
  const azHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  // 新建知识内联栏状态（先填真实名称与分类标签再创建，避免产生无名“新建知识条目”）
  const [createBarOpen, setCreateBarOpen] = useState(false)
  const [createTitle, setCreateTitle] = useState('')
  const [createTag, setCreateTag] = useState<string>('')
  const [createCustomTag, setCreateCustomTag] = useState('')
  const createTitleInRef = useRef<HTMLInputElement | null>(null)

  // 右栏当前条目、严格 [浏览 | 编辑] 双态与撤销栈
  const [selId, setSelId] = useState<string>(props.initialKbId ?? '')
  const detailReqSeqRef = useRef(0)
  const listReqSeqRef = useRef(0)
  const selIdRef = useRef(selId)
  selIdRef.current = selId
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      detailReqSeqRef.current += 1
      listReqSeqRef.current += 1
      if (azHudTimerRef.current != null) clearTimeout(azHudTimerRef.current)
    }
  }, [])
  const [detail, setDetail] = useState<KnowledgeItemDetail | null>(null)
  const [detailBusy, setDetailBusy] = useState(false)
  const [editView, setEditView] = useState<'view' | 'edit'>('view')
  const [editingTitle, setEditingTitle] = useState(false)
  const titleBeforeRef = useRef('')

  usePaperWheelZoom(paperCanvasRef, {
    enabled: !isCompactMobile && detail != null,
    onZoomDelta: (delta) => setPaperZoom((z) => clampPaperZoom(z + delta)),
    deps: [detail?.meta.id, editView, isCompactMobile],
  })
  const paperZoomStyle: Record<string, string | number> | undefined = !isCompactMobile && paperZoom !== 1
    ? { zoom: paperZoom }
    : undefined

  const [editTitle, setEditTitle] = useState('')
  const [editTags, setEditTags] = useState<string[]>([])
  const [editContent, setEditContent] = useState('')
  const draftRef = useRef('')
  draftRef.current = editContent
  const undoStackRef = useRef<string[]>([])
  const redoStackRef = useRef<string[]>([])
  const [, setHistTick] = useState(0)
  const editorFlushRef = useRef<(() => void) | null>(null)

  const [saving, setSaving] = useState(false)
  const [uploadingDoc, setUploadingDoc] = useState(false)
  const [uploadingImg, setUploadingImg] = useState(false)
  const [assetRev, setAssetRev] = useState(() => Date.now())
  const [zoomSrc, setZoomSrc] = useState('')
  const [tableModal, setTableModal] = useState<{
    initial: MdTable
    range: { start: number; end: number } | null
    insertAfterBlock?: EditableBlock | null
  } | null>(null)
  const [tagMgrOpen, setTagMgrOpen] = useState(false)
  const [detailMenuOpen, setDetailMenuOpen] = useState(false)
  const [askDelete, setAskDelete] = useState(false)
  const [rowMenuId, setRowMenuId] = useState('')
  const [rowDeleteConfirmId, setRowDeleteConfirmId] = useState('')
  const [pendingSelectId, setPendingSelectId] = useState<string | null>(null)
  const [askClose, setAskClose] = useState(false)

  const docInputRef = useRef<HTMLInputElement | null>(null)
  const nextAutoEditIdRef = useRef('')

  const loadProjectStatus = async (): Promise<void> => {
    if (!inProject) return
    try {
      const st = await apiGet<ProjectKnowledgeStatusResponse & { error?: string }>(
        `${API}/knowledge/project-status?dialog=${encodeURIComponent(projDir)}`,
      )
      if (st.ok === true) setProjStatus(st)
    } catch { /* ignore */ }
  }

  const loadList = async (keepSelectionId?: string): Promise<KnowledgeItemMeta[]> => {
    const listSeq = ++listReqSeqRef.current
    setLoading(true); setListErr('')
    try {
      const [j] = await Promise.all([
        apiGet<{
          ok?: boolean
          items?: KnowledgeItemMeta[]
          tagSuggestions?: string[]
          error?: string
        }>(API + '/knowledge/list'),
        loadProjectStatus(),
      ])
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: listReqSeqRef.current }, listSeq)) {
        return []
      }
      if (j.ok !== true || !Array.isArray(j.items)) {
        setListErr(String(j.error ?? '读取知识库失败'))
        return []
      }
      setItems(j.items)
      if (Array.isArray(j.tagSuggestions)) {
        setTagSuggestions(j.tagSuggestions)
      }
      const wantId = keepSelectionId ?? selIdRef.current
      if (wantId !== '' && j.items.some((x) => x.id === wantId)) {
        selIdRef.current = wantId
        setSelId(wantId)
      } else if (j.items.length > 0) {
        const sortedFirst = [...j.items].sort(compareKnowledgeItemsByPinyin)[0]
        selIdRef.current = sortedFirst.id
        setSelId(sortedFirst.id)
      } else {
        detailReqSeqRef.current += 1
        selIdRef.current = ''
        setSelId('')
        setDetail(null)
        setDetailBusy(false)
      }
      return j.items
    } catch (e) {
      if (isLatestRequest({ mounted: mountedRef.current, latestSeq: listReqSeqRef.current }, listSeq)) {
        setListErr(e instanceof Error ? e.message : String(e))
      }
      return []
    } finally {
      if (isLatestRequest({ mounted: mountedRef.current, latestSeq: listReqSeqRef.current }, listSeq)) {
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    void loadList(initKbId || undefined).then((loaded) => {
      if (initKbId !== '' && isCompactMobile) {
        setMobilePane(loaded.some((x) => x.id === initKbId) ? 'detail' : 'list')
      }
    })
  }, [projDir, initKbId])

  const loadDetail = async (id: string): Promise<void> => {
    const seq = ++detailReqSeqRef.current
    if (id === '') {
      if (mountedRef.current) {
        setDetail(null)
        setDetailBusy(false)
      }
      return
    }
    setDetailBusy(true)
    try {
      const j = await apiGet<{ ok?: boolean; item?: KnowledgeItemDetail; error?: string }>(
        API + '/knowledge/item?id=' + encodeURIComponent(id),
      )
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: detailReqSeqRef.current, currentId: selIdRef.current }, seq, id)) {
        return
      }
      if (j.ok === true && j.item != null) {
        setDetail(j.item)
        setEditTitle(j.item.meta.title)
        setEditTags(j.item.meta.tags ?? [])
        setEditContent(j.item.content)
        draftRef.current = j.item.content
        undoStackRef.current = []
        redoStackRef.current = []
        setHistTick((t) => t + 1)
        setAskDelete(false)
        setRowMenuId('')
        setRowDeleteConfirmId('')
        setEditingTitle(false)
        if (nextAutoEditIdRef.current === id) {
          nextAutoEditIdRef.current = ''
          setEditView('edit')
        } else {
          setEditView('view')
        }
      }
    } catch (e) {
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: detailReqSeqRef.current, currentId: selIdRef.current }, seq, id)) {
        return
      }
      props.toast('读取知识详情失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (isLatestRequest({ mounted: mountedRef.current, latestSeq: detailReqSeqRef.current, currentId: selIdRef.current }, seq, id)) {
        setDetailBusy(false)
      }
    }
  }

  useEffect(() => {
    if (selId !== '') {
      void loadDetail(selId)
    } else {
      detailReqSeqRef.current += 1
      setDetail(null)
      setDetailBusy(false)
    }
  }, [selId])

  useEffect(() => {
    if (createBarOpen) {
      const t = setTimeout(() => { createTitleInRef.current?.focus() }, 20)
      return () => clearTimeout(t)
    }
  }, [createBarOpen])

  // 全文防抖检索（始终启用，输入关键词即同步检索标题、标签与正文）
  useEffect(() => {
    const trimmed = q.trim()
    if (trimmed === '') {
      setFullTextHits({})
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      void apiGet<{ ok?: boolean; fullTextHitIds?: string[] }>(
        API + '/knowledge/list?q=' + encodeURIComponent(trimmed),
      ).then((j) => {
        if (!alive) return
        const next: Record<string, boolean> = {}
        for (const id of j.fullTextHitIds ?? []) next[id] = true
        setFullTextHits(next)
      }).catch(() => {
        if (alive) setFullTextHits({})
      })
    }, 240)
    return () => { alive = false; clearTimeout(timer) }
  }, [q])

  const isDirty = useMemo(() => {
    if (detail == null) return false
    if (editTitle.trim() !== detail.meta.title.trim()) return true
    if (!sameList(editTags, detail.meta.tags ?? [])) return true
    if (editContent.replace(/\r\n?/g, '\n').trim() !== detail.content.replace(/\r\n?/g, '\n').trim()) return true
    return false
  }, [detail, editTitle, editTags, editContent])

  // 撤销与重做（与 ArtifactEditModal 同口径）
  const applyContentEdit = (nextText: string): void => {
    const cur = draftRef.current
    if (nextText === cur) return
    const stack = undoStackRef.current
    if (stack[stack.length - 1] !== cur) {
      stack.push(cur)
      if (stack.length > 80) stack.shift()
    }
    redoStackRef.current = []
    draftRef.current = nextText
    setEditContent(nextText)
    setHistTick((t) => t + 1)
  }

  const undoEdit = (): void => {
    editorFlushRef.current?.()
    const stack = undoStackRef.current
    if (stack.length === 0) return
    const prev = stack.pop()!
    redoStackRef.current.push(draftRef.current)
    draftRef.current = prev
    setEditContent(prev)
    setHistTick((t) => t + 1)
  }

  const redoEdit = (): void => {
    editorFlushRef.current?.()
    const stack = redoStackRef.current
    if (stack.length === 0) return
    const next = stack.pop()!
    undoStackRef.current.push(draftRef.current)
    draftRef.current = next
    setEditContent(next)
    setHistTick((t) => t + 1)
  }

  // 项目绑定关系速查表
  const baselineById = useMemo(() => {
    const m = new Map<string, KnowledgeRefStatusView>()
    for (const b of projStatus?.baseline ?? []) m.set(b.id, b)
    return m
  }, [projStatus])

  const chapterRefsByKbId = useMemo(() => {
    const m = new Map<string, Array<{ chapterId: string; status: KnowledgeRefStatusView }>>()
    for (const [cid, list] of Object.entries(projStatus?.chapterRefs ?? {})) {
      for (const r of list) {
        const arr = m.get(r.id) ?? []
        arr.push({ chapterId: cid, status: r })
        m.set(r.id, arr)
      }
    }
    return m
  }, [projStatus])

  const unitRefsByKbId = useMemo(() => {
    const m = new Map<string, Array<{ unitId: string; status: KnowledgeRefStatusView }>>()
    for (const [uid, list] of Object.entries(projStatus?.unitRefs ?? {})) {
      for (const r of list) {
        const arr = m.get(r.id) ?? []
        arr.push({ unitId: uid, status: r })
        m.set(r.id, arr)
      }
    }
    return m
  }, [projStatus])

  const projUsedIdSet = useMemo(() => {
    const s = new Set<string>()
    for (const id of baselineById.keys()) s.add(id)
    for (const id of chapterRefsByKbId.keys()) s.add(id)
    for (const id of unitRefsByKbId.keys()) s.add(id)
    return s
  }, [baselineById, chapterRefsByKbId, unitRefsByKbId])

  const chapterTitleById = useMemo(
    () => new Map((props.projectChapters ?? []).map((c) => [c.id, c.title])),
    [props.projectChapters],
  )

  const unitTitleById = useMemo(
    () => new Map((props.projectNodes ?? []).map((n) => [n.id, n.title])),
    [props.projectNodes],
  )

  // 标签统计
  const allTagNames = useMemo(() => {
    const s = new Set<string>()
    for (const it of items) {
      for (const tg of it.tags ?? []) s.add(tg)
    }
    return [...s].sort(compareTextByPinyin)
  }, [items])

  const suggestedTagPool = useMemo(() => {
    const s = new Set<string>([...tagSuggestions, ...allTagNames])
    return [...s]
  }, [tagSuggestions, allTagNames])

  const searchTerms = useMemo(() => splitKnowledgeSearchTerms(q), [q])
  const preTagFiltered = useMemo(() => {
    return items.filter((it) => {
      if (inProject && onlyProjUsed && !projUsedIdSet.has(it.id)) return false
      return matchesKnowledgeSearchTerms(it, searchTerms, fullTextHits[it.id] === true)
    })
  }, [items, inProject, onlyProjUsed, projUsedIdSet, searchTerms, fullTextHits])

  const tagCategoryPills = useMemo(() => {
    const counts = new Map<string, number>()
    let untagged = 0
    for (const it of preTagFiltered) {
      if (!Array.isArray(it.tags) || it.tags.length === 0) untagged += 1
      else {
        for (const tg of it.tags) counts.set(tg, (counts.get(tg) ?? 0) + 1)
      }
    }
    const pills = [...counts.entries()]
      .sort((a, b) => compareTextByPinyin(a[0], b[0]))
      .map(([tag, count]) => ({ key: tag, label: tag, count }))
    if (untagged > 0) {
      pills.push({ key: UNTAGGED_FILTER_KEY, label: UNTAGGED_NODE_GROUP, count: untagged })
    }
    return pills
  }, [preTagFiltered])

  const filtered = useMemo(() => {
    const base = preTagFiltered.filter((it) => {
      if (tagFilter === '') return true
      if (tagFilter === UNTAGGED_FILTER_KEY) return (it.tags?.length ?? 0) === 0
      return (it.tags ?? []).includes(tagFilter)
    })
    return [...base].sort(compareKnowledgeItemsByPinyin)
  }, [preTagFiltered, tagFilter])

  const letterBuckets = useMemo(
    () => groupItemsByInitial(filtered, (it) => it.title),
    [filtered],
  )

  const availableLetterSet = useMemo(() => new Set(letterBuckets.map((b) => b.letter)), [letterBuckets])

  const tagGroups = useMemo(() => {
    const map = new Map<string, KnowledgeItemMeta[]>()
    const untagged: KnowledgeItemMeta[] = []
    for (const it of filtered) {
      if (!it.tags || it.tags.length === 0) {
        untagged.push(it)
      } else {
        for (const tg of it.tags) {
          const arr = map.get(tg) ?? []
          arr.push(it)
          map.set(tg, arr)
        }
      }
    }
    const sorted = [...map.entries()]
      .sort((a, b) => compareTextByPinyin(a[0], b[0]))
      .map(([name, list]) => ({ key: name, label: name, items: [...list].sort(compareKnowledgeItemsByPinyin) }))
    if (untagged.length > 0) {
      sorted.push({ key: UNTAGGED_FILTER_KEY, label: UNTAGGED_NODE_GROUP, items: untagged.sort(compareKnowledgeItemsByPinyin) })
    }
    return sorted
  }, [filtered])

  const jumpToLetter = (letter: string, showHud = false): void => {
    if (!availableLetterSet.has(letter)) return
    setActiveLetter(letter)
    if (showHud) {
      setAzHudLetter(letter)
      if (azHudTimerRef.current != null) clearTimeout(azHudTimerRef.current)
      azHudTimerRef.current = setTimeout(() => setAzHudLetter(''), 520)
    }
    const container = listRef.current
    if (container == null) return
    const sec = container.querySelector(`[data-kb-az="${letter}"]`) as HTMLElement | null
    if (sec != null) container.scrollTop = sec.offsetTop
  }

  const doSave = async (): Promise<boolean> => {
    if (detail == null) return false
    editorFlushRef.current?.()
    const t = editTitle.trim()
    if (t === '') { props.toast('知识标题不能为空'); return false }
    const savingId = detail.meta.id
    const submittedContent = draftRef.current
    const submittedTags = [...editTags]
    setSaving(true)
    try {
      const j = await apiPost<{ ok?: boolean; item?: KnowledgeItemDetail; error?: string }>(API + '/knowledge/save', {
        id: savingId,
        title: t,
        tags: submittedTags,
        content: submittedContent,
      })
      if (!mountedRef.current) return j.ok === true && j.item != null
      if (j.ok !== true || j.item == null) {
        props.toast(String(j.error ?? '保存失败'))
        return false
      }
      const commit = shouldCommitSaveResult({
        mounted: mountedRef.current,
        savingId,
        currentId: selIdRef.current,
        submittedContent,
        currentContent: draftRef.current,
      })
      if (commit.canApplyMeta) {
        setDetail(j.item)
        setEditTitle(j.item.meta.title)
        setEditTags(j.item.meta.tags ?? [])
        if (commit.canOverwriteDraft) {
          setEditContent(j.item.content)
          draftRef.current = j.item.content
        }
      }
      await loadList(selIdRef.current || j.item.meta.id)
      kbBroadcastMutated()
      if (mountedRef.current) {
        props.toast('已保存「' + j.item.meta.title + '」')
      }
      return true
    } catch (e) {
      if (mountedRef.current) {
        props.toast('保存失败：' + (e instanceof Error ? e.message : String(e)))
      }
      return false
    } finally {
      if (mountedRef.current) {
        setSaving(false)
      }
    }
  }

  // 键盘快捷键：Ctrl+S 保存，编辑态下 Ctrl+Z / Ctrl+Y 撤销重做（ref 持有最新闭包，生命周期内仅注册一次）
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})
  keyHandlerRef.current = (e: KeyboardEvent): void => {
    const targetEl = e.target as HTMLElement | null
    const inImPortal = targetEl != null && typeof targetEl.closest === 'function' && targetEl.closest('.sw-im-modal, .sw-im-portal, .sw-im-libpop, .sw-im-imgbox') != null
    if (inImPortal) return
    if (tableModal != null || tagMgrOpen || diffTarget != null) return
    if (!isModKey(e)) return
    const k = shortcutKeyOf(e)
    if (!e.shiftKey && k === 's') {
      if (detail != null && (editView === 'edit' || isDirty)) {
        e.preventDefault()
        e.stopPropagation()
        void doSave()
      }
      return
    }
    if (editView !== 'edit') return
    const tag = (targetEl?.tagName ?? '').toUpperCase()
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
    if (!e.shiftKey && k === 'z') {
      e.preventDefault()
      e.stopPropagation()
      editorFlushRef.current?.()
      if (undoStackRef.current.length > 0) undoEdit()
      return
    }
    if ((k === 'y' && !e.shiftKey) || (e.shiftKey && k === 'z')) {
      e.preventDefault()
      e.stopPropagation()
      if (redoStackRef.current.length > 0) redoEdit()
      return
    }
  }
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => { keyHandlerRef.current(e) }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [])

  const openCreateBar = (): void => {
    const defaultTag = tagFilter !== '' && tagFilter !== UNTAGGED_FILTER_KEY ? tagFilter : (tagSuggestions[0] ?? '')
    setCreateTag(defaultTag)
    setCreateCustomTag('')
    setCreateTitle('')
    setCreateBarOpen(true)
  }

  const submitCreateManual = async (): Promise<void> => {
    const t = createTitle.trim()
    if (t === '' || saving) return
    const chosenTag = createTag === '__custom__' ? createCustomTag.trim() : createTag.trim()
    setSaving(true)
    try {
      const j = await apiPost<{ ok?: boolean; item?: KnowledgeItemDetail; error?: string }>(API + '/knowledge/save', {
        title: t,
        tags: chosenTag !== '' ? [chosenTag] : [],
        content: `## 一、现状与背景概述\n\n在此直接点击段落编写可跨项目复用的现状事实、单位职责或政策依据。\n\n## 二、关键指标与台账\n\n| 序号 | 系统或事项名称 | 关键现状指标 | 说明 |\n| --- | --- | --- | --- |\n| 1 | 示例条目 | 运行正常 | 点击表格可直接可视化增删行列 |\n`,
      })
      if (j.ok !== true || j.item == null) {
        props.toast(String(j.error ?? '创建失败'))
        return
      }
      const createdId = j.item.meta.id
      setCreateBarOpen(false)
      setCreateTitle('')
      nextAutoEditIdRef.current = createdId
      await loadList(createdId)
      setSelId(createdId)
      setEditView('edit')
      if (isCompactMobile) setMobilePane('detail')
      kbBroadcastMutated()
      props.toast(`已创建「${j.item.meta.title}」，已进入所见即所得编辑态`)
    } catch (e) {
      props.toast('创建失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSaving(false)
    }
  }

  const onUploadDocuments = async (files: FileList | null): Promise<void> => {
    if (files == null || files.length === 0) return
    const fileArr = Array.from(files)
    setUploadingDoc(true)
    let lastCreatedId = ''
    let okCount = 0
    let archivedNewCount = 0
    let archivedDedupCount = 0
    const defaultTags = tagFilter !== '' && tagFilter !== UNTAGGED_FILTER_KEY ? [tagFilter] : []
    try {
      for (const f of fileArr) {
        const b64 = await kbReadFileAsBase64(f)
        const j = await apiPost<{
          ok?: boolean
          item?: KnowledgeItemDetail
          original?: OriginalItemMeta
          originalDeduplicated?: boolean
          warnings?: string[]
          error?: string
        }>(
          API + '/knowledge/import-file',
          {
            name: f.name,
            data: b64,
            tags: defaultTags,
          },
        )
        if (j.ok === true && j.item != null) {
          okCount += 1
          lastCreatedId = j.item.meta.id
          if (j.original != null) {
            if (j.originalDeduplicated === true) archivedDedupCount += 1
            else archivedNewCount += 1
          }
        } else {
          props.toast(`导入「${f.name}」失败：${String(j.error ?? '解析错误')}`)
        }
      }
      if (okCount > 0) {
        setCreateBarOpen(false)
        await loadList(lastCreatedId)
        if (lastCreatedId !== '') setSelId(lastCreatedId)
        setEditView('view')
        if (isCompactMobile) setMobilePane('detail')
        kbBroadcastMutated()
        const toastMsg = archivedDedupCount > 0
          ? (archivedNewCount > 0
            ? `已导入 ${String(okCount)} 份文档，原件已同步至文件管理（含 ${String(archivedDedupCount)} 份复用文件管理中已有原件）`
            : `已导入 ${String(okCount)} 份文档（含 ${String(archivedDedupCount)} 份复用文件管理中已有原件）`)
          : (archivedNewCount > 0
            ? `已导入 ${String(okCount)} 份文档，原件已同步至文件管理`
            : `已导入 ${String(okCount)} 份文档`)
        props.toast(toastMsg)
      }
    } catch (e) {
      props.toast('导入解析失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setUploadingDoc(false)
      if (docInputRef.current != null) docInputRef.current.value = ''
    }
  }

  const applyTableModal = (tbl: MdTable): void => {
    const md = serializeMdTable(tbl)
    const cur = tableModal
    setTableModal(null)
    if (cur == null) return
    const base = draftRef.current
    if (cur.range != null) {
      applyContentEdit(base.slice(0, cur.range.start) + md + base.slice(cur.range.end))
      return
    }
    if (cur.insertAfterBlock !== undefined) {
      applyContentEdit(insertBlockAfter(base, cur.insertAfterBlock, md))
    }
  }

  const uploadBlockImage = async (file: File, target: BlockImageUploadTarget): Promise<void> => {
    if (uploadingImg || detail == null) return
    if (file.size > 15 * 1024 * 1024) {
      props.toast('图片超过 15MB 上限，请压缩后再插入')
      return
    }
    setUploadingImg(true)
    try {
      const b64 = await kbReadFileAsBase64(file)
      const j = await apiPost<{ ok?: boolean; fileName?: string; error?: string }>(
        API + '/knowledge/upload-asset',
        { id: detail.meta.id, name: file.name, data: b64 },
      )
      if (j.ok !== true || !j.fileName) {
        props.toast(String(j.error ?? '上传图片失败'))
        return
      }
      const relPath = 'assets/' + j.fileName
      setAssetRev(Date.now())
      if (target.mode === 'replace') {
        const nextAlt = target.block.alt !== '' ? target.block.alt : ''
        applyContentEdit(replaceBlockSlice(draftRef.current, target.block, `![${nextAlt}](${relPath})`))
        props.toast('已替换图片')
      } else {
        applyContentEdit(insertBlockAfter(draftRef.current, target.block, `![](${relPath})`))
        props.toast('已插入图片')
      }
    } catch (e) {
      props.toast('上传图片失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setUploadingImg(false)
    }
  }

  const toggleCurrentProjectBaseline = async (kbId: string, kbTitle: string): Promise<void> => {
    if (!inProject || projBindBusy) return
    const curIds = (projStatus?.baseline ?? []).map((b) => b.id)
    const already = curIds.includes(kbId)
    const nextIds = already ? curIds.filter((id) => id !== kbId) : [...curIds, kbId]
    setProjBindBusy(true)
    try {
      const j = await apiPost<ProjectKnowledgeStatusResponse & { error?: string }>(
        API + '/knowledge/project-baseline',
        { dialog: projDir, ids: nextIds },
      )
      if (j.ok !== true) {
        props.toast(String(j.error ?? '设置失败'))
        return
      }
      setProjStatus(j)
      kbBroadcastMutated()
      props.onProjectBindingChanged?.()
      props.toast(already
        ? `已取消「${kbTitle}」的本项目通用参考`
        : `已将「${kbTitle}」设为本项目通用参考，AI 编写各章节时将自动引用`)
    } catch (e) {
      props.toast('操作失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setProjBindBusy(false)
    }
  }

  const doDeleteItem = async (target: KnowledgeItemMeta): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      const victimTitle = target.title
      const deletingSelected = target.id === selIdRef.current
      let nextKeepId = deletingSelected ? '' : selIdRef.current
      if (deletingSelected) {
        const idx = filtered.findIndex((x) => x.id === target.id)
        if (idx >= 0) {
          const adjacent = filtered[idx + 1] ?? filtered[idx - 1]
          if (adjacent != null) nextKeepId = adjacent.id
        }
      }
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/knowledge/delete', { id: target.id })
      if (j.ok !== true) {
        props.toast(String(j.error ?? '删除失败'))
        return
      }
      setAskDelete(false)
      setRowMenuId('')
      setRowDeleteConfirmId('')
      await loadList(nextKeepId)
      kbBroadcastMutated()
      props.toast('已删除知识「' + victimTitle + '」')
    } catch (e) {
      props.toast('删除失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSaving(false)
    }
  }

  const doDeleteCurrent = async (): Promise<void> => {
    if (detail == null) return
    await doDeleteItem(detail.meta)
  }

  const requestSelect = (nextId: string): void => {
    editorFlushRef.current?.()
    if (nextId === selId) {
      if (isCompactMobile) setMobilePane('detail')
      return
    }
    if (isDirty) {
      setPendingSelectId(nextId)
      return
    }
    selIdRef.current = nextId
    setSelId(nextId)
    if (isCompactMobile) setMobilePane('detail')
  }

  const requestClose = (): void => {
    editorFlushRef.current?.()
    if (isDirty) {
      setAskClose(true)
      return
    }
    props.onClose()
  }

  // 左栏标准列表行（完全对齐 NodeLibManager .sw-nlm-row）
  const renderRow = (it: KnowledgeItemMeta, opts?: { hideTag?: string; reactKey?: string; azAnchor?: string }): unknown => {
    const active = it.id === selId
    const baseRef = inProject ? baselineById.get(it.id) : undefined
    const cRefs = inProject ? (chapterRefsByKbId.get(it.id) ?? []) : []
    const uRefs = inProject ? (unitRefsByKbId.get(it.id) ?? []) : []
    const hasRevised = baseRef?.status === 'revised'
      || cRefs.some((r) => r.status.status === 'revised')
      || uRefs.some((r) => r.status.status === 'revised')
    const visibleTags = (it.tags ?? []).filter((t) => t !== opts?.hideTag)

    let rightBadge: unknown = null
    if (inProject && hasRevised) {
      rightBadge = h(UiBadge, { tone: 'amber', size: 'xs', title: '全局知识库有新修订，点击右侧可查看对比' }, '有更新')
    } else if (inProject && baseRef != null) {
      rightBadge = h(UiBadge, { tone: 'green', size: 'xs', title: '已设为本项目通用参考（全项目章节自动引用）' }, '通用参考')
    } else if (inProject && cRefs.length > 0) {
      rightBadge = h(UiBadge, { tone: 'purple', size: 'xs', title: `已按章绑定到本项目 ${String(cRefs.length)} 个章（章下子节自动继承）` }, `${String(cRefs.length)}章关联`)
    } else if (inProject && uRefs.length > 0) {
      rightBadge = h(UiBadge, { tone: 'blue', size: 'xs', title: `已关联到本项目 ${String(uRefs.length)} 个章节` }, `${String(uRefs.length)}节关联`)
    } else if (visibleTags.length > 0) {
      rightBadge = h(UiBadge, { tone: 'blue', size: 'xs', title: visibleTags.join('、') }, visibleTags[0])
    }

    const tipLines = [
      it.title,
      (it.tags ?? []).length > 0 ? '分类标签：' + it.tags.join('、') : '分类标签：未设置标签',
      kbProvenanceTextOf(it, it.chars),
    ]
    if (it.summary) tipLines.push('摘要：' + it.summary)

    const rowMenuOpen = rowMenuId === it.id
    const rowConfirmDel = rowDeleteConfirmId === it.id
    return h('div', {
      key: opts?.reactKey ?? ('kbr-' + it.id),
      role: 'button',
      tabIndex: 0,
      'data-kb-az': opts?.azAnchor,
      className: 'sw-nlm-row' + (active ? ' on' : ''),
      title: tipLines.join('\n'),
      onClick: () => requestSelect(it.id),
      onKeyDown: (e: { key: string; preventDefault: () => void }) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          requestSelect(it.id)
        }
      },
    },
      h('span', { className: 'sw-nlm-rowmain' },
        h('span', { className: 'sw-nlm-rowt' }, it.title),
      ),
      rightBadge,
      h(SplitRowMoreMenu, {
        open: rowMenuOpen,
        onToggle: () => {
          setRowDeleteConfirmId('')
          setRowMenuId((cur) => (cur === it.id ? '' : it.id))
        },
        onClose: () => { setRowMenuId(''); setRowDeleteConfirmId('') },
        ariaLabel: '更多资料操作',
        title: '更多操作',
      },
        !rowConfirmDel
          ? h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-split-more-item danger',
            disabled: saving,
            title: '从全局知识库删除该资料',
            onClick: () => setRowDeleteConfirmId(it.id),
          }, h(UiIcon, { name: 'trash' }), '删除')
          : h('div', { className: 'sw-split-more-confirm', role: 'alert' },
            h('div', { className: 'sw-split-more-confirm-t' }, '确认从全局知识库删除该资料？'),
            h('div', { className: 'sw-split-more-confirm-acts' },
              h('button', {
                type: 'button',
                className: 'sw-mini danger',
                disabled: saving,
                onClick: () => { void doDeleteItem(it) },
              }, saving ? '删除中…' : '确认'),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: saving,
                onClick: () => setRowDeleteConfirmId(''),
              }, '取消'),
            ),
          ),
      ),
    )
  }

  // 引导卡片（空态默认展示，让存用逻辑一眼看懂）
  const renderOnboardingCard = (): unknown => h('div', { className: 'sw-kb-onboard' },
    h('div', { className: 'sw-kb-onboard-hd' },
      h('div', { className: 'sw-kb-onboard-t' }, '全局知识库：一次沉淀，所有方案项目随取随用'),
      h('div', { className: 'sw-kb-onboard-sub' },
        '把常写的业主单位概况、政务云现状、网络架构、政策法规或系统台账放在这里，后续写新项目方案时不用再到处翻旧文档、也不用给每个章节重复传附件。'),
    ),
    h('div', { className: 'sw-kb-onboard-sec' },
      h('div', { className: 'sw-kb-onboard-sect' }, '第一步：怎么把资料放进来？（3 种方式）'),
      h('div', { className: 'sw-kb-onboard-grid' },
        h('div', { className: 'sw-kb-onboard-card' },
          h('b', null, '1. 导入既有文档'),
          h('span', null, '点击左上角「+ 新增知识 → 导入文档」，自动提取 Word、PDF、Excel 或 Markdown 中的正文、表格与内嵌配图供编辑复用，并自动将原件同步归档至「文件管理」（按内容指纹去重）。'),
        ),
        h('div', { className: 'sw-kb-onboard-card' },
          h('b', null, '2. 直接新建编写'),
          h('span', null, '点击左上角「+ 新增知识 → 新建空白知识」，在标准 A4 纸面上像全局预览一样所见即所得编写标题、段落、表格与图片。'),
        ),
        h('div', { className: 'sw-kb-onboard-card' },
          h('b', null, '3. 从项目章节存入'),
          h('span', null, '在任意项目已写好的章节右上角点「存入知识库」，一键把成熟章节沉淀下来供下个项目复用。'),
        ),
      ),
    ),
    h('div', { className: 'sw-kb-onboard-sec' },
      h('div', { className: 'sw-kb-onboard-sect' }, '第二步：在项目里怎么使用？（3 个场景按需选用）'),
      h('div', { className: 'sw-kb-onboard-grid' },
        h('div', { className: 'sw-kb-onboard-card' },
          h('b', null, '场景 A · 全项目通用参考'),
          h('span', null, '进入具体项目后点顶部「知识库」，把该项目的共用背景点一下「设为本项目通用参考」，AI 写所有章节时都会自动参考。'),
        ),
        h('div', { className: 'sw-kb-onboard-card' },
          h('b', null, '场景 B · 单章节专属参考'),
          h('span', null, '某份资料只给某一节看？打开该章节的「节点配置 → 本地文件」，关联对应知识条目即可，零文件拷贝。'),
        ),
        h('div', { className: 'sw-kb-onboard-card' },
          h('b', null, '场景 C · 写正文时引用或改写'),
          h('span', null, '在章节正文「编辑」窗口点顶栏「引用知识库」，挑选现成小节直接插入，或让 AI 结合新项目名称改写后插入。'),
        ),
      ),
    ),
    h('div', { className: 'sw-kb-onboard-acts' },
      h(UiButton, { variant: 'primary', size: 'md', onClick: openCreateBar }, '+ 新建第一条知识'),
      h(UiButton, { variant: 'soft', size: 'md', onClick: () => docInputRef.current?.click() }, '导入 Word / PDF / Excel 文档'),
    ),
  )

  const curBaseRef = detail != null && inProject ? baselineById.get(detail.meta.id) : undefined
  const curChapterRefs = detail != null && inProject ? (chapterRefsByKbId.get(detail.meta.id) ?? []) : []
  const curUnitRefs = detail != null && inProject ? (unitRefsByKbId.get(detail.meta.id) ?? []) : []
  const curIsBaseline = curBaseRef != null
  const curRevisedChapter = curChapterRefs.find((c) => c.status.status === 'revised')
  const curRevisedUnitId = curBaseRef?.status === 'revised'
    ? '__baseline__'
    : (curRevisedChapter != null
      ? 'chapter:' + curRevisedChapter.chapterId
      : curUnitRefs.find((u) => u.status.status === 'revised')?.unitId)

  const kbHelpButton = h(InfoHelpButton, {
    title: '知识库怎么存、怎么用？',
    align: 'right',
    items: [
      { label: '1. 导入与自动云同步', value: '导入文档自动提取正文、表格与内嵌配图供编辑复用，并自动将原件同步归档至「文件管理」（支持自动云同步与按内容指纹去重）。也可直接在纸面新建编写，或在项目写好的章节右上角点「存入知识库」。' },
      { label: '2. 全项目共用', value: '在项目内打开「知识库」，点击右上角「设为本项目通用参考」，该项目生成所有章节时 AI 都会自动参考这份资料。' },
      { label: '3. 按章/单节与写稿引用', value: '可在项目目录树右键某章配置「本章知识库」（整章自动继承），或在某节「节点配置 → 本地文件」单独关联；也可在正文编辑器点「引用知识库」截取段落直插 / AI 按本项目改写后插入。' },
    ],
  })

  const createBarEl = createBarOpen
    ? h('div', { key: 'kb-createbar', className: 'sw-fdes-sub', style: { margin: isCompactMobile ? '10px 14px 4px' : '10px 14px 6px' } },
      h('div', { className: 'sw-fdes-row', style: { flexWrap: 'wrap' } },
        h('b', { style: { fontSize: '13.5px' } }, '新建知识资料'),
        h(UiSelectMenu, {
          block: true,
          style: { flex: '0 1 180px', minWidth: '140px', width: 'auto' },
          ariaLabel: '选择分类标签',
          value: createTag,
          searchable: suggestedTagPool.length + 2 > 8,
          searchPlaceholder: '搜索分类标签…',
          options: [
            { value: '', label: '暂不设分类标签' },
            ...suggestedTagPool.map((tg) => ({ value: tg, label: '分类：' + tg })),
            { value: '__custom__', label: '+ 自定义新分类…' },
          ],
          onChange: (v: string) => setCreateTag(v),
        }),
        createTag === '__custom__'
          ? h('input', {
            className: 'sw-input',
            style: { flex: '0 1 160px', minWidth: '120px' },
            value: createCustomTag,
            placeholder: '输入新分类名称',
            onChange: (e: { target: { value: string } }) => setCreateCustomTag(e.target.value),
          })
          : null,
        h('input', {
          ref: createTitleInRef,
          className: 'sw-input',
          style: { flex: '1 1 240px', minWidth: '180px' },
          value: createTitle,
          placeholder: '输入知识标题（如：政务云资源现状、单位职责概述）',
          onChange: (e: { target: { value: string } }) => setCreateTitle(e.target.value),
          onKeyDown: (e: { key: string }) => {
            if (e.key === 'Enter' && createTitle.trim() !== '') void submitCreateManual()
            if (e.key === 'Escape') setCreateBarOpen(false)
          },
        }),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: saving || createTitle.trim() === '',
          onClick: () => { void submitCreateManual() },
        }, saving ? '创建中…' : '创建并开始编辑'),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: saving,
          onClick: () => setCreateBarOpen(false),
        }, '取消'),
      ),
    )
    : null

  const askCloseBannerEl = askClose
    ? h('div', { key: 'kb-askclose', className: 'sw-closeguard', role: 'alert' },
      h('span', null, '当前知识内容有未保存的修改，是否保存后再关闭？'),
      h('span', { className: 'sw-grow' }),
      h('button', { type: 'button', className: 'sw-btn pri', disabled: saving, onClick: () => { void doSave().then((ok) => { if (ok) props.onClose() }) } }, '保存并关闭'),
      h('button', { type: 'button', className: 'sw-btn', onClick: () => { setAskClose(false); props.onClose() } }, '放弃修改'),
      h('button', { type: 'button', className: 'sw-btn', onClick: () => setAskClose(false) }, '取消'),
    )
    : null

  const pendingSelectBannerEl = pendingSelectId != null
    ? h('div', { key: 'kb-pendsel', className: 'sw-closeguard', role: 'alert' },
      h('span', null, '当前知识内容有改动尚未保存，切换条目将丢失未保存修改。'),
      h('span', { className: 'sw-grow' }),
      h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: saving,
        onClick: () => {
          const target = pendingSelectId
          void doSave().then((ok) => {
            if (ok && target != null) {
              setPendingSelectId(null)
              setSelId(target)
              if (isCompactMobile) setMobilePane('detail')
            }
          })
        },
      }, '保存并切换'),
      h('button', {
        type: 'button',
        className: 'sw-btn',
        onClick: () => {
          const target = pendingSelectId
          setPendingSelectId(null)
          if (target != null) {
            setSelId(target)
            if (isCompactMobile) setMobilePane('detail')
          }
        },
      }, '放弃并切换'),
      h('button', { type: 'button', className: 'sw-btn', onClick: () => setPendingSelectId(null) }, '取消'),
    )
    : null

  const addKnowledgeMenuBtnEl = h(SplitAddMenuButton, {
    label: '+ 新增知识',
    busyLabel: '导入中…',
    busy: uploadingDoc,
    disabled: saving,
    ariaLabel: '新增知识',
    title: '新建空白知识或导入文档解析入库',
    menuAriaLabel: '新增知识方式',
    items: [
      {
        key: 'create-blank',
        label: '新建空白知识',
        desc: '进入所见即所得纸面新建编写',
        disabled: saving,
        onSelect: openCreateBar,
      },
      {
        key: 'import-doc',
        label: '导入文档',
        desc: '解析文档入库并自动同步原件至文件管理',
        disabled: uploadingDoc,
        onSelect: () => { docInputRef.current?.click() },
      },
    ],
  })

  const desktopWinControlsEl = !isCompactMobile
    ? h(SplitModalWinControls, {
      help: kbHelpButton,
      fullscreen: isFullscreen,
      onToggleFullscreen: () => setFullscreen((v) => !v),
      onClose: requestClose,
    })
    : null

  const renderDetailTitleMetaContent = (): unknown => detail == null
    ? null
    : [
      h('div', { key: 'kb-sticky-top', className: 'sw-nlm-sticky-top' },
        editingTitle
          ? h('input', {
            className: 'sw-input sw-nlm-title-in',
            value: editTitle,
            autoFocus: true,
            'aria-label': '知识标题',
            placeholder: '输入知识标题',
            onInput: (e: { target: { value: string } }) => setEditTitle(e.target.value),
            onBlur: () => {
              if (editTitle.trim() === '') setEditTitle(titleBeforeRef.current)
              setEditingTitle(false)
            },
            onKeyDown: (e: KeyboardEvent) => {
              e.stopPropagation()
              if (e.key === 'Enter') {
                e.preventDefault()
                if (editTitle.trim() === '') setEditTitle(titleBeforeRef.current)
                setEditingTitle(false)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setEditTitle(titleBeforeRef.current)
                setEditingTitle(false)
              }
            },
          })
          : h('button', {
            type: 'button',
            className: 'sw-nlm-title-btn',
            title: '点击修改知识标题',
            onClick: () => {
              titleBeforeRef.current = editTitle
              setEditingTitle(true)
            },
          }, editTitle.trim() || detail.meta.title),
        ...editTags.slice(0, 3).map((tg) => h(UiBadge, {
          key: 'htg-' + tg,
          tone: 'blue',
          size: 'xs',
          title: '点击调整或管理标签',
          onClick: () => setTagMgrOpen(true),
        }, tg)),
        editTags.length === 0
          ? h(UiBadge, {
            tone: 'neutral',
            size: 'xs',
            title: '点击为当前知识添加或管理标签',
            onClick: () => setTagMgrOpen(true),
          }, '+ 标签')
          : null,
        editTags.length > 3
          ? h(UiBadge, {
            tone: 'neutral',
            size: 'xs',
            title: '点击调整或管理标签',
            onClick: () => setTagMgrOpen(true),
          }, `+${String(editTags.length - 3)}`)
          : null,
      ),
      h('div', { key: 'kb-meta-row', className: 'sw-nlm-sticky-path sw-kb-meta-row' },
        h('span', {
          className: 'sw-kb-meta-prov',
          title: kbProvenanceTextOf(detail.meta, editContent.length),
        }, kbProvenanceTextOf(detail.meta, editContent.length)),
        (detail.meta.sourceOriginalId ?? '').trim() !== ''
          ? h(UiBadge, {
            key: 'kb-orig-link',
            tone: 'green',
            size: 'xs',
            title: props.onOpenOriginal != null
              ? '在「文件管理」中查看并定位对应原件'
              : (isCompactMobile || isMobileOrTabletShareEnv() || hasDshmFilePreviewBridge() || hasDshmDirectFileShareBridge()
                ? '下载对应原件（或在「文件管理」中在线预览）'
                : '在新窗口查看或下载对应原件'),
            onClick: () => {
              const origId = (detail.meta.sourceOriginalId ?? '').trim()
              if (origId === '') return
              if (props.onOpenOriginal != null) {
                props.onOpenOriginal(origId)
                return
              }
              const url = `${API}/originals/file?id=${encodeURIComponent(origId)}`
              const avoidBlankNav = isCompactMobile
                || isMobileOrTabletShareEnv()
                || hasDshmFilePreviewBridge()
                || hasDshmDirectFileShareBridge()
              if (avoidBlankNav) {
                try {
                  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
                    const a = document.createElement('a')
                    a.href = url + '&download=1'
                    a.download = (detail.meta.rawFileName ?? '').trim() || origId
                    a.click()
                    props.toast('已开始下载原件，也可在「文件管理」中在线预览')
                    return
                  }
                } catch { /* ignore */ }
                props.toast('请前往「文件管理」在线预览或下载对应原件')
                return
              }
              try {
                if (typeof window !== 'undefined' && typeof window.open === 'function') {
                  window.open(url, '_blank', 'noopener,noreferrer')
                } else if (typeof document !== 'undefined') {
                  const a = document.createElement('a')
                  a.href = url
                  a.target = '_blank'
                  a.rel = 'noopener noreferrer'
                  a.click()
                }
              } catch { /* ignore */ }
            },
          }, '查看原件 ↗')
          : null,
        inProject && curChapterRefs.length > 0
          ? h('span', { className: 'sw-kb-meta-sep', 'aria-hidden': 'true' }, '·')
          : null,
        inProject && curChapterRefs.length > 0
          ? h('span', { className: 'sw-kb-meta-chap' },
            '按章绑定（向下穿透）：' + curChapterRefs.map((c) => chapterTitleById.get(c.chapterId) ?? c.chapterId).join('、'))
          : null,
        inProject && curUnitRefs.length > 0
          ? h('span', { className: 'sw-kb-meta-sep', 'aria-hidden': 'true' }, '·')
          : null,
        inProject && curUnitRefs.length > 0
          ? h('span', { className: 'sw-kb-meta-unit' },
            '章节单独关联：' + curUnitRefs.map((u) => unitTitleById.get(u.unitId) ?? u.unitId).join('、'))
          : null,
      ),
    ]

  const renderDetailContent = (): unknown => detail == null
    ? h('div', { style: { flex: 1, overflow: 'auto', padding: '12px 18px' } },
      detailBusy
        ? h(UiEmptyState, { title: '正在加载知识内容…' })
        : renderOnboardingCard(),
    )
    : h(UnifiedDocRibbon, {
      key: 'kb-doc-ribbon',
      active: editView === 'edit',
      isMobile: isCompactMobile,
      variant: 'editor',
      canUndo: undoStackRef.current.length > 0,
      canRedo: redoStackRef.current.length > 0,
      onUndo: undoEdit,
      onRedo: redoEdit,
      ariaLabel: '正文与表格格式工具栏',
      slotAriaLabel: '正文与表格格式按钮区',
      floatAriaLabel: '自由悬浮格式工具栏',
      render: (ribbon) => [
        ribbon.topRibbonEl,
        h('div', { key: 'work', className: 'sw-edwork' },
          editView === 'edit'
            ? h('div', { className: 'sw-edpane-prev is-paper-canvas', ref: paperCanvasRef },
              h('div', { style: paperZoomStyle },
                h(RenderedBlockEditor, {
                  value: editContent,
                  onChange: applyContentEdit,
                  flushRef: editorFlushRef,
                  dir: 'kb:' + detail.meta.id,
                  rev: assetRev,
                  format: docFormat,
                  toolbarPortalTarget: ribbon.portalTarget,
                  ...(isCompactMobile
                    ? {}
                    : {
                      paperVisual: {
                        enabled: true,
                        initialPaperSize: docFormat?.page?.size === 'A3' ? 'A3' : 'A4',
                        initialOrientation: docFormat?.page?.orientation === 'landscape' ? 'landscape' : 'portrait',
                        alwaysSheet: true,
                        standalone: true,
                        padStyle,
                      },
                    }),
                  toast: props.toast,
                  onSave: () => { void doSave() },
                  onPreview: setZoomSrc,
                  onEditTable: (tbl: MdTable, range: { start: number; end: number }) => {
                    setTableModal({ initial: tbl, range })
                  },
                  onInsertTableAfter: (block: EditableBlock | null) => {
                    setTableModal({ initial: createEmptyMdTable(3, 4), range: null, insertAfterBlock: block })
                  },
                  onUploadImage: (file: File, target: BlockImageUploadTarget) => uploadBlockImage(file, target),
                  imgBusy: uploadingImg,
                }),
              ),
            )
            : h('div', {
              className: 'sw-edpane-prev' + (isCompactMobile ? '' : ' is-paper-canvas'),
              ref: paperCanvasRef,
              onDoubleClick: () => setEditView('edit'),
              title: '提示：点右上角「编辑」或双击纸面即可直接修改内容',
            },
              editContent.trim() === ''
                ? h(UiEmptyState, {
                  className: 'sw-edpane-prev-empty',
                  title: '当前知识内容为空',
                  description: '点击右上角「编辑」开始撰写',
                })
                : isCompactMobile
                  ? h(ArtPreview, {
                    text: editContent,
                    dir: 'kb:' + detail.meta.id,
                    rev: assetRev,
                    docFormat,
                    onPreview: setZoomSrc,
                  })
                  : h('div', { className: 'sw-be-sheets standalone', style: paperZoomStyle },
                    h('div', { className: a4PaperClassName('sw-be-sheet'), style: padStyle },
                      h(ArtPreview, {
                        text: editContent,
                        dir: 'kb:' + detail.meta.id,
                        rev: assetRev,
                        docFormat,
                        density: 'paper',
                        onPreview: setZoomSrc,
                      }),
                    ),
                  ),
            ),
        ),
        ribbon.bottomRibbonEl,
        ribbon.floatingCardEl,
      ],
    })

  return h(Sheet, {
    title: inMobileDetail ? '知识详情' : (inProject ? '知识库' : '全局知识库'),
    bare: !isCompactMobile,
    headLeft: inMobileDetail
      ? h('button', {
        type: 'button',
        className: 'sw-mob-backbtn sw-kb-mob-back',
        'data-sw-no-swipe-back': '1',
        onClick: () => {
          setDetailMenuOpen(false)
          setAskDelete(false)
          setMobilePane('list')
        },
      }, '‹ 知识列表')
      : undefined,
    wide: true,
    className: 'sw-nlm-sheet sw-kb-sheet' + (isFullscreen ? ' is-fullscreen' : '') + (inMobileDetail ? ' is-mob-detail' : '') + (!isCompactMobile ? ' sw-split-sheet' : ''),
    wrapClassName: 'sw-mgr-fullwrap' + (props.overSheet === true ? ' sw-asm-over' : '') + (isFullscreen ? ' is-fullscreen' : ''),
    onClose: requestClose,
    onEscape: () => {
      if (tableModal != null || tagMgrOpen || diffTarget != null || zoomSrc !== '' || askClose || pendingSelectId != null) return
      if (detailMenuOpen || askDelete) { setDetailMenuOpen(false); setAskDelete(false); return }
      if (rowMenuId !== '') { setRowMenuId(''); setRowDeleteConfirmId(''); return }
      if (inMobileDetail) { setMobilePane('list'); return }
      if (isFullscreen) { setFullscreen(false); return }
      requestClose()
    },
    headAction: isCompactMobile
      ? h('div', { className: 'sw-nlm-hacts sw-kb-headacts' },
        inMobileDetail
          ? null
          : h('div', { className: 'sw-kb-headtools', 'data-sw-no-swipe-back': '1' },
            h('button', {
              type: 'button',
              className: 'sw-btn sw-kb-head-tagbtn' + (tagMgrOpen ? ' on' : ''),
              title: detail != null ? '为当前知识打标签或管理全部分类标签' : '管理知识库全部分类标签',
              onClick: () => setTagMgrOpen(true),
            }, '标签管理'),
            addKnowledgeMenuBtnEl,
          ),
        kbHelpButton,
      )
      : undefined,
  },
    h('div', { className: 'sw-nlm' },
      h('input', {
        ref: docInputRef,
        type: 'file',
        multiple: true,
        accept: '.docx,.doc,.pdf,.xlsx,.md,.markdown,.txt,.csv',
        style: { display: 'none' },
        onChange: (e: { target: { files: FileList | null } }) => { void onUploadDocuments(e.target.files) },
      }),
      listErr !== '' ? h('div', { className: 'sw-err', style: { margin: isCompactMobile ? '8px 14px' : '0' } }, listErr) : null,

      isCompactMobile ? createBarEl : null,
      isCompactMobile ? askCloseBannerEl : null,
      isCompactMobile ? pendingSelectBannerEl : null,

      (() => {
        const showGroupSwitch = items.length > 5 && tagCategoryPills.length > 0
        const effectiveViewMode: 'flat' | 'group' = showGroupSwitch ? viewMode : 'flat'
        const showAzIndex = effectiveViewMode === 'flat' && filtered.length > 0 && !loading
        const showTagRow = inProject || (items.length > 0 && tagCategoryPills.length > 0)
        const hideTagFlat = tagFilter !== '' && tagFilter !== UNTAGGED_FILTER_KEY ? tagFilter : undefined

        const kbSideTopEl = h('div', { className: 'sw-kb-ltop' },
          h('div', { className: 'sw-kb-lsearch' },
            h(SplitModalSearchInput, {
              value: q,
              onChange: setQ,
              placeholder: '搜索标题、标签或正文…',
              ariaLabel: '搜索知识库',
              inputClassName: 'sw-nlm-q',
              clearLabel: '清空搜索词',
            }),
          ),
          showTagRow
            ? h('div', { className: 'sw-kb-ltags', role: 'tablist', 'aria-label': '按分类标签筛选', 'data-sw-no-swipe-back': '1' },
              inProject
                ? h('button', {
                  key: 'kbtc-proj-used',
                  type: 'button',
                  role: 'tab',
                  'aria-selected': onlyProjUsed,
                  className: 'sw-uip-pill is-proj' + (onlyProjUsed ? ' on' : ''),
                  title: '只看当前项目已启用或章节已关联的知识资料',
                  onClick: () => setOnlyProjUsed((v) => !v),
                },
                  h('span', { className: 'sw-uip-pill-lbl' }, '本项目已用'),
                  h('span', { className: 'sw-uip-pill-cnt' }, String(projUsedIdSet.size)),
                )
                : null,
              items.length > 0 && tagCategoryPills.length > 0
                ? h(UiFilterPills<string>, {
                  value: tagFilter,
                  ariaLabel: '按分类标签筛选',
                  options: [
                    { value: '', label: '全部', count: preTagFiltered.length },
                    ...tagCategoryPills.map((tc) => ({
                      value: tc.key,
                      label: tc.label,
                      count: tc.count,
                      tone: tc.key === UNTAGGED_FILTER_KEY ? ('muted' as const) : ('default' as const),
                    })),
                  ],
                  onChange: (next) => setTagFilter(next !== '' && next === tagFilter ? '' : next),
                })
                : null,
            )
            : null,
          showGroupSwitch
            ? h('div', { className: 'sw-kb-lmode', role: 'group', 'aria-label': '列表排序分组' },
              h('span', { className: 'sw-kb-lmode-cnt' }, `共 ${String(filtered.length)} 条`),
              h(UiSegmented<'flat' | 'group'>, {
                value: viewMode,
                size: 'sm',
                role: 'group',
                ariaLabel: '列表排序分组',
                options: [
                  { value: 'flat', label: '首字母' },
                  { value: 'group', label: '标签组' },
                ],
                onChange: setViewMode,
              }),
            )
            : null,
        )

        const kbSideBodyEl = h('div', { className: 'sw-nlm-listwrap' },
          h('div', {
            ref: listRef,
            className: 'sw-nlm-list',
          },
            loading
              ? h(UiEmptyState, { compact: true, title: '正在读取知识库…' })
              : items.length === 0
                ? h(UiEmptyState, {
                  compact: true,
                  title: '知识库暂无资料',
                  description: '点击左上角「+ 新增知识」即可新建或导入常用资料。',
                })
                : filtered.length === 0
                  ? h(UiEmptyState, {
                    compact: true,
                    title: onlyProjUsed ? '本项目尚未启用任何知识资料' : '没有匹配当前筛选条件的知识',
                    action: h(UiButton, {
                      variant: 'primary',
                      size: 'sm',
                      onClick: () => { setQ(''); setTagFilter(''); setOnlyProjUsed(false) },
                    }, '查看全部知识'),
                  })
                  : effectiveViewMode === 'flat'
                    ? (showAzIndex
                      ? letterBuckets.map((b) => h('div', { key: 'kbaz-' + b.letter, className: 'sw-nlm-azsec' },
                        h('div', { className: 'sw-nlm-azsec-h', 'data-kb-az': b.letter },
                          h('span', { className: 'sw-nlm-azsec-l' }, b.letter),
                          h('span', { className: 'sw-nlm-azsec-c' }, String(b.items.length)),
                        ),
                        ...b.items.map((it) => renderRow(it, { hideTag: hideTagFlat })),
                      ))
                      : filtered.map((it) => renderRow(it, { hideTag: hideTagFlat })))
                    : tagGroups.map((grp) => {
                      const opened = collapsedGroups[grp.key] !== true
                      const hasSelected = selId !== '' && grp.items.some((x) => x.id === selId)
                      const hideTag = grp.key === UNTAGGED_FILTER_KEY ? undefined : grp.key
                      return h('div', { key: 'kbgrp-' + grp.key, className: 'sw-nlm-grp' },
                        h('div', {
                          className: 'sw-nlm-grp-h' + (opened ? ' is-open' : '') + (hasSelected ? ' is-active' : ''),
                          onClick: () => setCollapsedGroups((prev) => ({ ...prev, [grp.key]: opened })),
                        },
                          h('span', { className: 'sw-nlm-grp-caret', 'aria-hidden': 'true' }, opened ? '▾' : '▸'),
                          h('span', { className: 'sw-nlm-grp-t' }, grp.label),
                          h('span', { className: 'sw-nlm-grp-cnt' }, String(grp.items.length)),
                        ),
                        opened
                          ? h('div', { className: 'sw-nlm-grp-kids' },
                            ...grp.items.map((it) => renderRow(it, {
                              hideTag,
                              reactKey: grp.key + '::' + it.id,
                            })),
                          )
                          : null,
                      )
                    }),
          ),
          showAzIndex
            ? h(SplitModalAzRail, {
              availableLetters: availableLetterSet,
              activeLetter,
              hudLetter: azHudLetter,
              ariaLabel: '首字母快速索引',
              onSelectLetter: jumpToLetter,
            })
            : null,
        )

        const renderDetailActs = (includeMobileDelete: boolean): unknown => detail == null
          ? null
          : [
            inProject && curRevisedUnitId != null
              ? h(UiBadge, {
                key: 'kb-act-rev',
                tone: 'amber',
                size: 'sm',
                title: '全局知识库中这篇资料有新修改，点击查看新增/删减对比',
                onClick: () => setDiffTarget({ kbId: detail.meta.id, unitId: curRevisedUnitId }),
              }, '查看更新对比')
              : null,
            inProject
              ? h('button', {
                key: 'kb-act-base',
                type: 'button',
                disabled: projBindBusy,
                className: 'sw-kb-proj-toggle' + (curIsBaseline ? ' is-on' : ''),
                title: curIsBaseline
                  ? '当前已作为本项目通用参考（AI 写各章节时自动参考），点击可取消'
                  : '开启后，本项目生成所有章节时 AI 都会自动参考这篇资料，无需逐节传附件',
                onClick: () => { void toggleCurrentProjectBaseline(detail.meta.id, editTitle.trim() || detail.meta.title) },
              }, curIsBaseline ? '✓ 已设为本项目通用参考' : '+ 设为本项目通用参考')
              : null,

            h(UiSegmented<'view' | 'edit'>, {
              key: 'kb-act-seg',
              value: editView,
              size: 'sm',
              role: 'tablist',
              ariaLabel: '视图模式',
              options: [
                { value: 'view', label: '浏览', title: '纯净 A4 纸面浏览态' },
                { value: 'edit', label: '编辑', title: '在 A4 纸面上直接点击标题、段落、表格与图片进行所见即所得编辑' },
              ],
              onChange: (next) => {
                if (next === 'view') editorFlushRef.current?.()
                setEditView(next)
              },
            }),

            editView === 'view' && editContent.trim() !== '' && hasDshmReadAloudBridge()
              ? h(UiButton, {
                key: 'kb-act-aloud',
                variant: 'soft',
                size: 'sm',
                title: '使用系统语音朗读当前知识正文',
                onClick: () => {
                  const r = invokeDshmReadAloud(stripMarkdownForSpeech(editContent))
                  props.toast(r.ok ? '已开始系统朗读' : r.error)
                },
              }, '朗读')
              : null,

            editView === 'view' && editContent.trim() !== '' && hasDshmTextShareBridge()
              ? h(UiButton, {
                key: 'kb-act-share',
                variant: 'soft',
                size: 'sm',
                title: '通过系统分享发送当前知识纯文本',
                onClick: () => {
                  const cleaned = stripMarkdownForSpeech(editContent)
                  const title = editTitle.trim() || detail.meta.title.trim()
                  const payload = title !== '' && cleaned !== '' ? `${title}\n\n${cleaned}` : (cleaned || title)
                  const r = invokeDshmTextShare(payload)
                  props.toast(r.ok ? '已调起系统分享' : r.error)
                },
              }, '分享')
              : null,

            (editView === 'edit' || isDirty)
              ? h(UiButton, {
                key: 'kb-act-save',
                variant: 'primary',
                size: 'sm',
                disabled: saving || !isDirty,
                title: '保存对当前知识资料的修改（Ctrl+S）',
                onClick: () => { void doSave() },
              },
                h(UiIcon, { name: 'save' }),
                saving ? '保存中…' : (isDirty ? '保存' : '已保存'),
              )
              : null,

            includeMobileDelete
              ? h(SplitRowMoreMenu, {
                key: 'kb-act-more',
                open: detailMenuOpen,
                onToggle: () => {
                  setAskDelete(false)
                  setDetailMenuOpen((v) => !v)
                },
                onClose: () => {
                  setDetailMenuOpen(false)
                  setAskDelete(false)
                },
                ariaLabel: '更多知识操作',
                title: '更多操作',
              },
                !askDelete
                  ? h('button', {
                    type: 'button',
                    role: 'menuitem',
                    className: 'sw-split-more-item danger',
                    disabled: saving,
                    title: '从全局知识库删除该资料',
                    onClick: () => setAskDelete(true),
                  }, '删除知识')
                  : h('div', { className: 'sw-split-more-confirm', role: 'alert' },
                    h('div', { className: 'sw-split-more-confirm-t' }, '确认从全局知识库删除该知识？'),
                    h('div', { className: 'sw-split-more-confirm-acts' },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: saving,
                        onClick: () => {
                          setDetailMenuOpen(false)
                          void doDeleteCurrent()
                        },
                      }, saving ? '删除中…' : '确认删除'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: saving,
                        onClick: () => setAskDelete(false),
                      }, '取消'),
                    ),
                  ),
              )
              : null,
          ]

        return h(SplitModalFrame, {
          isMobile: isCompactMobile,
          mobilePane,
          sideTitle: inProject ? '知识库' : '全局知识库',
          sideActions: [
            h(UiButton, {
              key: 'kb-side-tag',
              variant: 'soft',
              size: 'sm',
              active: tagMgrOpen,
              className: 'sw-kb-head-tagbtn',
              title: detail != null ? '为当前知识打标签或管理全部分类标签' : '管理知识库全部分类标签',
              onClick: () => setTagMgrOpen(true),
            }, '标签管理'),
            addKnowledgeMenuBtnEl,
          ],
          sideTop: kbSideTopEl,
          sideBody: kbSideBodyEl,
          mainEmpty: detail == null,
          mainHeaderClassName: detail != null ? 'sw-kb-det-head' : undefined,
          mainHeaderLeft: detail != null ? renderDetailTitleMetaContent() : undefined,
          mainHeaderLeftClassName: 'sw-hdr-titlewrap sw-nlm-sticky-l',
          mainHeaderActions: detail != null ? renderDetailActs(isCompactMobile) : undefined,
          mainHeaderActionsClassName: 'sw-kb-det-acts',
          winControls: desktopWinControlsEl,
          body: !isCompactMobile
            ? [
              createBarEl,
              askCloseBannerEl,
              pendingSelectBannerEl,
              renderDetailContent(),
            ]
            : renderDetailContent(),
          bodyOverlay: !isCompactMobile && detail != null
            ? h(FloatingHoverPill, { key: 'kb-zoom-pill', ariaLabel: '纸面缩放控制' },
              h(UnifiedPaperZoomBar, {
                zoom: paperZoom,
                onChangeZoom: (next) => setPaperZoom(clampPaperZoom(next)),
                ariaLabel: '纸面缩放控制',
                selectAriaLabel: '纸面缩放比例',
              }),
            )
            : undefined,
        })
      })(),
    ),

    h(ImageLightbox, { src: zoomSrc, onClose: () => setZoomSrc('') }),

    tableModal != null
      ? h(MdTableModal, {
        initial: tableModal.initial,
        isEdit: tableModal.range != null,
        onApply: applyTableModal,
        onClose: () => setTableModal(null),
      })
      : null,

    tagMgrOpen
      ? h(KnowledgeTagManagerModal, {
        items,
        tagSuggestions,
        ...(detail != null
          ? {
            currentTitle: editTitle.trim() || detail.meta.title,
            currentTags: editTags,
            currentResetKey: detail.meta.id,
            onChangeCurrentTags: setEditTags,
          }
          : {}),
        toast: props.toast,
        onDone: async (chg) => {
          if (chg?.deletedTag && tagFilter === chg.deletedTag) setTagFilter('')
          if (chg?.renamedFrom && chg.renamedTo && tagFilter === chg.renamedFrom) setTagFilter(chg.renamedTo)
          if (Array.isArray(chg?.tagSuggestions)) setTagSuggestions(chg.tagSuggestions)
          if (chg?.deletedTag) {
            setEditTags((prev) => prev.filter((x) => x !== chg.deletedTag))
          } else if (chg?.renamedFrom && chg.renamedTo) {
            const from = chg.renamedFrom
            const to = chg.renamedTo
            setEditTags((prev) => [...new Set(prev.map((x) => (x === from ? to : x)))])
          }
          await loadList(selId)
          if (selId !== '' && !isDirty && (chg?.deletedTag != null || chg?.renamedFrom != null)) {
            await loadDetail(selId)
          }
        },
        onClose: () => setTagMgrOpen(false),
      })
      : null,

    diffTarget != null && inProject
      ? h(KnowledgeDiffModal, {
        dir: projDir,
        kbId: diffTarget.kbId,
        unitId: diffTarget.unitId,
        toast: props.toast,
        onSynced: () => {
          void loadProjectStatus()
          props.onProjectBindingChanged?.()
        },
        onClose: () => setDiffTarget(null),
      })
      : null,
  )
}
