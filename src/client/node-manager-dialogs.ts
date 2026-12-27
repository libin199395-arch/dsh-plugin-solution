/**
 * 节点库管理独立弹窗组件（从 src/client/node-manager.ts 抽离）：
 * - TagManagerModal：全库自定义标签的重命名/合并与移除；
 * - SyncToProjectsModal：节点库配置差异预览、字段勾选与一键同步到项目。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import type {
  LibrarySyncProjectView, LibrarySyncResponse, LibrarySyncResultView, LibrarySyncTargetsResponse,
} from '../api.js'
import { InfoHelpButton, Sheet } from './ui-shared.js'

export const UNTAGGED_NODE_GROUP = '未设置标签'
export const UNTAGGED_FILTER_KEY = '__untagged__'
export const AZ_INDEX_LETTERS: readonly string[] = [
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
  'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '#',
]

const ZH_PINYIN_COLLATOR: Intl.Collator = (() => {
  try { return new Intl.Collator('zh-Hans-CN-u-co-pinyin') } catch { return new Intl.Collator('zh-CN') }
})()

const PINYIN_INITIAL_ANCHORS: ReadonlyArray<readonly [string, string]> = [
  ['A', '阿'], ['B', '丷'], ['C', '嚓'], ['D', '咑'], ['E', '妸'],
  ['F', '发'], ['G', '旮'], ['H', '哈'], ['J', '丌'], ['K', '咔'],
  ['L', '垃'], ['M', '呣'], ['N', '嗯'], ['O', '喔'], ['P', '妑'],
  ['Q', '七'], ['R', '呥'], ['S', '仨'], ['T', '他'], ['W', '屲'],
  ['X', '夕'], ['Y', '丫'], ['Z', '帀'],
]

const POLYPHONE_PREFIX_INITIALS: ReadonlyArray<readonly [string, string]> = [
  ['行业', 'H'], ['调优', 'T'], ['调研', 'T'], ['调整', 'T'], ['调试', 'T'],
  ['长期', 'C'], ['长远', 'C'], ['长度', 'C'], ['长效', 'C'],
  ['重复', 'C'], ['重新', 'C'], ['重构', 'C'], ['重庆', 'C'],
  ['会计', 'K'], ['厦门', 'X'],
]

function stripLeadingDecor(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  const stripped = trimmed.replace(/^[\s([{（【《「『"'“‘·•\-—_]+/, '')
  return stripped !== '' ? stripped : trimmed
}

function singleCharPinyinInitial(ch: string): string {
  if (/^[A-Za-z]$/.test(ch)) return ch.toUpperCase()
  const cp = ch.codePointAt(0) ?? 0
  if (cp >= 0xff21 && cp <= 0xff3a) return String.fromCharCode(cp - 0xff21 + 65)
  if (cp >= 0xff41 && cp <= 0xff5a) return String.fromCharCode(cp - 0xff41 + 65)
  if (!/\p{Script=Han}/u.test(ch)) return '#'
  if (ZH_PINYIN_COLLATOR.compare(ch, '阿') < 0 || ZH_PINYIN_COLLATOR.compare(ch, '咗') > 0) return '#'
  let letter = 'A'
  for (const [L, anchor] of PINYIN_INITIAL_ANCHORS) {
    if (ZH_PINYIN_COLLATOR.compare(ch, anchor) >= 0) letter = L
    else break
  }
  return letter
}

/** 提取标题或标签的拼音首字母（A-Z，非中英文字符归入 #） */
export function pinyinInitialOf(text: string): string {
  const clean = stripLeadingDecor(text)
  if (clean === '') return '#'
  for (const [prefix, letter] of POLYPHONE_PREFIX_INITIALS) {
    if (clean.startsWith(prefix)) return letter
  }
  return singleCharPinyinInitial(clean[0])
}

/** 提取整串的连续拼音首字母缩写（供搜索框输入如 xmztz 快速命中「项目总投资估算」） */
export function pinyinInitialsSequenceOf(text: string): string {
  const clean = text.trim()
  if (clean === '') return ''
  let out = ''
  let i = 0
  while (i < clean.length) {
    let matched = false
    for (const [prefix, letter] of POLYPHONE_PREFIX_INITIALS) {
      if (clean.startsWith(prefix, i)) {
        out += letter
        const second = singleCharPinyinInitial(prefix[1])
        if (second !== '#') out += second
        i += prefix.length
        matched = true
        break
      }
    }
    if (matched) continue
    const ch = clean[i]
    const init = singleCharPinyinInitial(ch)
    if (init !== '#') out += init
    else if (/^[0-9]$/.test(ch)) out += ch
    i += 1
  }
  return out.toLowerCase()
}

function azLetterRank(letter: string): number {
  if (letter.length === 1 && letter >= 'A' && letter <= 'Z') return letter.charCodeAt(0) - 65
  return 26
}

/** 按拼音首字母桶（A-Z 在前、# 置底）+ 同桶拼音字典序比较文本 */
export function compareTextByPinyin(a: string, b: string): number {
  const la = pinyinInitialOf(a)
  const lb = pinyinInitialOf(b)
  const ra = azLetterRank(la)
  const rb = azLetterRank(lb)
  if (ra !== rb) return ra - rb
  const ca = stripLeadingDecor(a)
  const cb = stripLeadingDecor(b)
  const cmp = ZH_PINYIN_COLLATOR.compare(ca, cb)
  return cmp !== 0 ? cmp : a.localeCompare(b, 'zh-Hans-CN')
}

export function compareNodeRowsByPinyin<T extends { title: string; key: string }>(a: T, b: T): number {
  const cmp = compareTextByPinyin(a.title, b.title)
  return cmp !== 0 ? cmp : a.key.localeCompare(b.key)
}

/** 规范化提取节点标签列表（去空白与重复；无标签返回空数组） */
export function tagsOfNodeRow(r: { tags?: readonly string[] | null }): string[] {
  if (!Array.isArray(r.tags)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of r.tags) {
    const t = typeof raw === 'string' ? raw.trim() : ''
    if (t !== '' && !seen.has(t)) {
      seen.add(t)
      out.push(t)
    }
  }
  return out
}

/** 节点管理专用 · 紧凑标签编辑行（回车新增 + 纯白可滚动联想复用全库已有标签 + 与只读所属场景徽标分层） */
export function CompactTagsRow(props: {
  value: string[]
  onChange: (next: string[]) => void
  allTags: Array<{ name: string; count: number }>
  scenarios?: string[]
  resetKey?: string
}): unknown {
  const [input, setInput] = useState('')
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const prevReset = useRef(props.resetKey)
  if (prevReset.current !== props.resetKey) {
    prevReset.current = props.resetKey
    if (input !== '') setInput('')
    if (open) setOpen(false)
  }

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      if (boxRef.current != null && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const commitTag = (raw: string): void => {
    const t = raw.trim()
    if (t === '' || t.length > 20 || /[\r\n]/.test(t)) return
    if (!curVal.includes(t)) props.onChange([...curVal, t])
    setInput('')
    setOpen(false)
  }

  const q = input.trim().toLowerCase()
  const curVal = Array.isArray(props.value) ? props.value : []
  const allTagList = Array.isArray(props.allTags) ? props.allTags : []
  const suggestions = allTagList.filter((x) => !curVal.includes(x.name) && (q === '' || x.name.toLowerCase().includes(q)))
  const scenarios = Array.isArray(props.scenarios) ? props.scenarios : []

  return h('div', { className: 'sw-nlm-infrow' },
    h('span', {
      className: 'sw-nlm-infk',
      title: '自定义标签仅用于节点库内区分同名节点、筛选与归类，不会写入 Word 标题或派工提示词',
    }, '标签'),
    h('div', { className: 'sw-nlm-infv' },
      ...curVal.map((t) => h('span', { key: 'tg-' + t, className: 'sw-nlm-tag is-edit', title: t },
        h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
          h('span', { className: 'sw-mq-inner' }, t),
        ),
        h('button', {
          type: 'button',
          className: 'sw-nlm-tagx',
          title: '移除标签「' + t + '」',
          'aria-label': '移除标签 ' + t,
          onClick: () => props.onChange(curVal.filter((x) => x !== t)),
        }, '×'),
      )),
      h('div', { className: 'sw-nlm-tagbox', ref: boxRef },
        h('input', {
          type: 'text',
          className: 'sw-nlm-tagin',
          value: input,
          maxLength: 20,
          placeholder: '+ 添加标签',
          'aria-label': '添加自定义标签',
          onFocus: () => setOpen(true),
          onInput: (e: { target: { value: string } }) => { setInput(e.target.value); setOpen(true) },
          onKeyDown: (e: KeyboardEvent) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitTag(input)
            } else if (e.key === 'Escape') {
              setOpen(false)
            }
          },
        }),
        open && (suggestions.length > 0 || (input.trim() !== '' && !props.value.includes(input.trim())))
          ? h('div', { className: 'sw-nlm-tagdrop', role: 'listbox', 'aria-label': '可选已有标签' },
            input.trim() !== '' && !props.value.includes(input.trim()) && !suggestions.some((s) => s.name === input.trim())
              ? h('button', {
                type: 'button',
                className: 'sw-nlm-tagopt',
                onMouseDown: (e: MouseEvent) => e.preventDefault(),
                onClick: () => commitTag(input),
              },
                h('span', null, '新增标签「' + input.trim() + '」'),
                h('span', { className: 'sw-nlm-tagopt-cnt' }, '回车'),
              )
              : null,
            ...suggestions.map((s) => h('button', {
              key: 'sug-' + s.name,
              type: 'button',
              className: 'sw-nlm-tagopt',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => commitTag(s.name),
            },
              h('span', null, s.name),
              h('span', { className: 'sw-nlm-tagopt-cnt' }, String(s.count) + ' 个节点'),
            )),
          )
          : null,
      ),
      scenarios.length > 0
        ? h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', marginLeft: '4px', paddingLeft: '6px', borderLeft: '1px solid var(--sw-hairline, #e2e8f0)' } },
          h('span', { className: 'sw-dim', style: { fontSize: '11px' } }, '所属场景：'),
          ...scenarios.map((sc) => h('span', {
            key: 'scb-' + sc,
            className: 'sw-nlm-belong',
            title: sc + '（只读：由场景框架自动归属）',
          }, h('span', {
            className: 'sw-mq-wrap is-inline sw-pill-mq',
            'data-sw-mq-auto': '1',
          }, h('span', { className: 'sw-mq-inner' }, sc)))),
        )
        : null,
    ),
  )
}

export type LibSyncFieldKey =
  | 'prompt' | 'figures' | 'skills' | 'acceptance' | 'title'
  | 'mode' | 'form' | 'model' | 'reasoningEffort' | 'action'

export const LIB_SYNC_FIELDS_UI: ReadonlyArray<{
  key: LibSyncFieldKey
  label: string
  hint: string
}> = [
  { key: 'prompt', label: '提示词（清覆盖）', hint: '删掉项目里该节点的提示词覆盖文件，恢复读取节点库最新版' },
  { key: 'figures', label: '图产物', hint: '同步节点库里配置的图/附加产物（figures）' },
  { key: 'skills', label: '默认技能', hint: '同步节点库里配置的默认技能（skills）' },
  { key: 'model', label: '默认模型', hint: '同步节点库里配置的默认模型与供应商（model / llmProvider）' },
  { key: 'reasoningEffort', label: '思考深度', hint: '同步节点库里配置的默认思考深度（reasoningEffort）' },
  { key: 'action', label: '派工开头提示词', hint: '同步节点库里配置的节点派工开头提示词（action）' },
  { key: 'acceptance', label: 'AI审查', hint: '同步节点库里配置的 AI 审查要点（acceptance）' },
  { key: 'title', label: '节点名称', hint: '同步节点库里配置的节点名称（title）' },
  { key: 'mode', label: '执行方式 / 固定模板', hint: '同步节点库里的执行方式（mode）与固定模板片段（cmd），并清除项目级模板覆盖以恢复读库最新版' },
  { key: 'form', label: '表单结构', hint: '同步节点库里的表单字段定义（仅更新字段结构，严禁清空项目已填数据）' },
]

export interface TagManagerModalProps {
  dir: string
  allTags: Array<{ name: string; count: number }>
  onClose: () => void
  onChanged: (evt: { action: 'rename' | 'delete'; tag: string; newTag?: string }) => Promise<void> | void
  toast: (s: string) => void
}

/** 节点管理 · 标签管理弹窗（查看全库标签节点数、重命名/合并与删除） */
export function TagManagerModal(props: TagManagerModalProps): unknown {
  const [renaming, setRenaming] = useState<{ tag: string; next: string } | null>(null)
  const [deleting, setDeleting] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const runManageTag = async (action: 'rename' | 'delete', tag: string, newTag?: string): Promise<void> => {
    if (busy) return
    setBusy(true)
    setErr('')
    try {
      const j = await apiPost<{
        ok?: boolean
        affectedCount?: number
        allTags?: Array<{ name: string; count: number }>
        error?: string
      }>(API + '/library/tags/manage', {
        dir: props.dir,
        action,
        tag,
        ...(newTag !== undefined ? { newTag } : {}),
      })
      if (j.ok !== true) {
        setErr(String(j.error ?? '操作失败'))
        return
      }
      setRenaming(null)
      setDeleting('')
      props.toast(action === 'rename'
        ? '已将标签「' + tag + '」更新为「' + String(newTag ?? '') + '」（影响 ' + String(j.affectedCount ?? 0) + ' 个节点）'
        : '已从 ' + String(j.affectedCount ?? 0) + ' 个节点移除标签「' + tag + '」')
      await props.onChanged({ action, tag, newTag })
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return h(Sheet, {
    key: 'nlm-tag-mgr',
    title: '标签管理',
    onClose: () => { if (!busy) props.onClose() },
    headAction: h(InfoHelpButton, {
      title: '标签管理说明',
      align: 'right',
      items: [
        { label: '标签数量', value: '共 ' + String(props.allTags.length) + ' 个自定义标签' },
        '重命名到已有标签会自动合并去重；删除标签不会删除节点。',
        '自定义标签仅用于节点库区分与筛选，不进入 Word 成稿。',
      ],
    }),
  },
    h('div', { className: 'sw-kb-tmgr-body sw-nlm-tmgr-body' },
      err !== '' ? h('div', { className: 'sw-instr-err', role: 'alert', style: { marginBottom: '4px' } }, err) : null,
      props.allTags.length === 0
        ? h('div', { className: 'sw-vempty' }, '当前节点库还没有自定义标签，请在右侧「基本信息 → 标签」中为节点添加。')
        : h('div', { className: 'sw-kb-tmgr-list' },
          ...props.allTags.map((item) => {
            const isRen = renaming?.tag === item.name
            const isDel = deleting === item.name
            return h('div', { key: 'tm-' + item.name, className: 'sw-nlm-tmgr-row' },
              isRen
                ? [
                  h('div', { key: 'rn-info', className: 'sw-kb-tmgr-info' },
                    h('input', {
                      type: 'text',
                      className: 'sw-input sw-kb-tmgr-rin',
                      maxLength: 20,
                      value: renaming.next,
                      autoFocus: true,
                      placeholder: '输入新标签名（输入已有标签名可合并）',
                      onInput: (e: { target: { value: string } }) => setRenaming({ tag: item.name, next: e.target.value }),
                      onKeyDown: (e: KeyboardEvent) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void runManageTag('rename', item.name, renaming.next)
                        } else if (e.key === 'Escape') {
                          setRenaming(null)
                        }
                      },
                    }),
                  ),
                  h('div', { key: 'rn-acts', className: 'sw-kb-tmgr-acts' },
                    h('button', {
                      type: 'button',
                      className: 'sw-mini pri',
                      disabled: busy || renaming.next.trim() === '' || renaming.next.trim() === item.name,
                      onClick: () => { void runManageTag('rename', item.name, renaming.next) },
                    }, busy ? '保存中…' : '确定'),
                    h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      disabled: busy,
                      onClick: () => setRenaming(null),
                    }, '取消'),
                  ),
                ]
                : isDel
                  ? [
                    h('div', { key: 'cf-info', className: 'sw-kb-tmgr-info' },
                      h('span', { className: 'sw-kb-tmgr-ask' }, '确认从 ' + String(item.count) + ' 个节点移除「' + item.name + '」？'),
                    ),
                    h('div', { key: 'cf-acts', className: 'sw-kb-tmgr-acts' },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: busy,
                        onClick: () => { void runManageTag('delete', item.name) },
                      }, busy ? '移除中…' : '确认移除'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: busy,
                        onClick: () => setDeleting(''),
                      }, '取消'),
                    ),
                  ]
                  : [
                    h('div', { key: 'info', className: 'sw-kb-tmgr-info' },
                      h('span', { className: 'sw-kb-tmgr-name', title: item.name }, item.name),
                      h('span', { className: 'sw-kb-tmgr-cnt' }, String(item.count) + ' 个节点'),
                    ),
                    h('div', { key: 'acts', className: 'sw-kb-tmgr-acts' },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: busy,
                        onClick: () => { setDeleting(''); setRenaming({ tag: item.name, next: item.name }) },
                      }, '重命名/合并'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini sw-kb-tmgr-del',
                        disabled: busy,
                        onClick: () => { setRenaming(null); setDeleting(item.name) },
                      }, '删除'),
                    ),
                  ],
            )
          }),
        ),
    ),
  )
}

export interface SyncToProjectsModalProps {
  dir: string
  scenarioName: string
  initialScope: 'all' | 'one'
  currentNodeKey: string
  currentNodeTitle: string
  onClose: () => void
  toast: (s: string) => void
}

/** 节点管理 · 节点配置同步到项目弹窗（项目差异预览 + 字段勾选 + 一键同步） */
export function SyncToProjectsModal(props: SyncToProjectsModalProps): unknown {
  const hasCurrentNode = props.currentNodeKey !== '' && props.currentNodeTitle !== ''
  const [syncScope, setSyncScope] = useState<'all' | 'one'>(
    props.initialScope === 'one' && hasCurrentNode ? 'one' : 'all',
  )
  const [syncFields, setSyncFields] = useState<Record<string, boolean>>({
    prompt: true, figures: true, skills: true, model: true, reasoningEffort: true,
    action: true, acceptance: true, title: true, mode: true, form: true,
  })
  const [syncProjects, setSyncProjects] = useState<LibrarySyncProjectView[]>([])
  const [syncSel, setSyncSel] = useState<Record<string, boolean>>({})
  const [syncLoading, setSyncLoading] = useState(false)
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncErr, setSyncErr] = useState('')
  const [syncResults, setSyncResults] = useState<LibrarySyncResultView[] | null>(null)

  const loadSyncProjects = async (scope: 'all' | 'one', fields: Record<string, boolean>): Promise<void> => {
    const key = scope === 'one' ? props.currentNodeKey : ''
    setSyncLoading(true)
    setSyncErr('')
    try {
      const qStr = '?dir=' + encodeURIComponent(props.dir)
        + (key !== '' ? '&key=' + encodeURIComponent(key) : '')
      const j = await apiGet<LibrarySyncTargetsResponse & { error?: string }>(API + '/library/projects' + qStr)
      if (j.ok !== true) { setSyncErr(String(j.error ?? '读取项目列表失败')); setSyncProjects([]); return }
      const list = Array.isArray(j.projects) ? j.projects : []
      setSyncProjects(list)
      const sel: Record<string, boolean> = {}
      for (const p of list) {
        if (p.error !== '' || p.running === true || p.diff == null) continue
        const cnt = LIB_SYNC_FIELDS_UI.reduce((s, f) => s + (fields[f.key] === true ? (p.diff![f.key]?.length ?? 0) : 0), 0)
        if (cnt > 0) sel[p.dir] = true
      }
      setSyncSel(sel)
    } catch (e: unknown) {
      setSyncErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSyncLoading(false)
    }
  }

  useEffect(() => {
    void loadSyncProjects(syncScope, syncFields)
    // 仅在弹窗挂载时按初始范围加载候选项目差异
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const submitSync = async (): Promise<void> => {
    if (syncBusy) return
    const dirs = syncProjects.filter((p) => syncSel[p.dir] === true).map((p) => p.dir)
    if (dirs.length === 0) { setSyncErr('先勾选要同步的项目'); return }
    const fields = LIB_SYNC_FIELDS_UI.filter((f) => syncFields[f.key] === true).map((f) => f.key)
    if (fields.length === 0) { setSyncErr('至少勾选一项要同步的字段'); return }
    setSyncBusy(true)
    setSyncErr('')
    try {
      const j = await apiPost<LibrarySyncResponse & { error?: string }>(API + '/library/sync', {
        dir: props.dir,
        projects: dirs,
        fields,
        ...(syncScope === 'one' && props.currentNodeKey !== '' ? { key: props.currentNodeKey } : {}),
      })
      if (j.ok !== true) { setSyncErr(String(j.error ?? '同步失败')); return }
      const results = Array.isArray(j.results) ? j.results : []
      setSyncResults(results)
      const ok = results.filter((x) => x.ok === true).length
      props.toast('节点配置同步到项目：成功 ' + String(ok) + ' 个 / 失败 ' + String(results.length - ok) + ' 个')
      await loadSyncProjects(syncScope, syncFields)
    } catch (e: unknown) {
      setSyncErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSyncBusy(false)
    }
  }

  return h(Sheet, {
    key: 'nlm-sync',
    title: '节点配置同步到项目',
    sub: props.scenarioName + (syncScope === 'one' && hasCurrentNode ? ' · 仅 ' + props.currentNodeTitle : ' · 全部节点'),
    wide: true,
    onClose: () => { if (!syncBusy) props.onClose() },
    footer: h('div', { className: 'sw-sheet-f' },
      h('span', {
        className: 'sw-footl',
        title: '勾选哪几类才同步哪几类；「提示词（清覆盖）」会删除项目里手工改过的提示词覆盖文件，让节点恢复读取节点管理最新版。产物与确认状态保留。',
      }, '按勾选项同步；「提示词（清覆盖）」会删项目手工覆盖文件，产物与确认状态保留。'),
      h('button', { className: 'sw-btn', disabled: syncBusy, onClick: props.onClose }, '关闭'),
      h('button', {
        className: 'sw-btn pri',
        disabled: syncBusy || syncLoading || !syncProjects.some((p) => syncSel[p.dir] === true),
        title: '把勾选的节点配置字段同步写进选中的项目',
        onClick: () => { void submitSync() },
      }, syncBusy ? '同步中…' : '开始同步'),
    ),
  },
    h('div', { className: 'sw-form' },
      hasCurrentNode
        ? h('div', { className: 'sw-sync-groups' },
          h('span', { className: 'sw-sync-groups-l' }, '同步范围：'),
          h('label', { className: 'sw-ed-check' },
            h('input', {
              type: 'radio',
              name: 'nlm-sync-scope',
              checked: syncScope === 'all',
              disabled: syncBusy,
              onChange: () => { setSyncScope('all'); setSyncResults(null); void loadSyncProjects('all', syncFields) },
            }),
            '全部节点'),
          h('label', { className: 'sw-ed-check' },
            h('input', {
              type: 'radio',
              name: 'nlm-sync-scope',
              checked: syncScope === 'one',
              disabled: syncBusy,
              onChange: () => { setSyncScope('one'); setSyncResults(null); void loadSyncProjects('one', syncFields) },
            }),
            '仅当前节点（' + props.currentNodeTitle + '）'),
        )
        : null,
      h('div', { className: 'sw-sync-groups' },
        h('span', { className: 'sw-sync-groups-l' }, '同步哪几类：'),
        ...LIB_SYNC_FIELDS_UI.map((f) => {
          const n = syncProjects.reduce((s, p) => s + ((p.diff?.[f.key] ?? []).length), 0)
          return h('label', { key: f.key, className: 'sw-ed-check', title: f.hint },
            h('input', {
              type: 'checkbox',
              checked: syncFields[f.key] === true,
              disabled: syncBusy,
              onChange: (e: { target: { checked: boolean } }) => setSyncFields((cur) => ({ ...cur, [f.key]: e.target.checked })),
            }),
            f.label + '（' + String(n) + '）')
        }),
      ),
      syncLoading
        ? h('div', { className: 'sw-hint' }, '正在读项目与节点配置差异…')
        : syncProjects.length === 0
          ? h('div', { className: 'sw-hint' }, '还没有用这个场景建的项目。')
          : h('div', { className: 'sw-cmp-list' },
            ...syncProjects.map((p) => {
              const df = p.diff
              const can = p.error === '' && p.running !== true
              const count = LIB_SYNC_FIELDS_UI.reduce((s, f) => s + (syncFields[f.key] === true ? (df?.[f.key] ?? []).length : 0), 0)
              return h('label', { key: p.dir, className: 'sw-cmp-row' },
                h('input', {
                  type: 'checkbox',
                  checked: syncSel[p.dir] === true,
                  disabled: !can || syncBusy || count === 0,
                  onChange: () => setSyncSel((s) => ({ ...s, [p.dir]: !(s[p.dir] === true) })),
                }),
                h('div', { className: 'sw-cmp-main' },
                  h('span', { className: 'sw-cmp-title' },
                    p.name + (p.running === true ? '（正在跑，不能同步）' : '') + (p.version > 0 ? '（板子 v' + String(p.version) + '）' : '')),
                  h('div', { className: 'sw-hint', style: { wordBreak: 'break-all' } }, p.dir),
                  p.error !== ''
                    ? h('div', { className: 'sw-create-err', role: 'alert' }, p.error)
                    : df == null
                      ? h('div', { className: 'sw-hint' }, '没有差异')
                      : h('div', { className: 'sw-cmp-tags' },
                        h('span', { className: 'sw-cmp-badge' + (df.prompt.length > 0 ? ' new' : '') }, '提示词覆盖 ' + String(df.prompt.length)),
                        h('span', { className: 'sw-cmp-badge' + (df.figures.length > 0 ? ' new' : '') }, '图产物 ' + String(df.figures.length)),
                        h('span', { className: 'sw-cmp-badge' + (df.skills.length > 0 ? ' new' : '') }, '默认技能 ' + String(df.skills.length)),
                        h('span', { className: 'sw-cmp-badge' + ((df.model?.length ?? 0) > 0 ? ' new' : '') }, '默认模型 ' + String(df.model?.length ?? 0)),
                        h('span', { className: 'sw-cmp-badge' + ((df.reasoningEffort?.length ?? 0) > 0 ? ' new' : '') }, '思考深度 ' + String(df.reasoningEffort?.length ?? 0)),
                        h('span', { className: 'sw-cmp-badge' + ((df.action?.length ?? 0) > 0 ? ' new' : '') }, '开头提示词 ' + String(df.action?.length ?? 0)),
                        h('span', { className: 'sw-cmp-badge' + (df.acceptance.length > 0 ? ' new' : '') }, 'AI审查 ' + String(df.acceptance.length)),
                        h('span', { className: 'sw-cmp-badge' }, '名称 ' + String(df.title.length)),
                        h('span', { className: 'sw-cmp-badge' + ((df.mode?.length ?? 0) > 0 ? ' new' : '') }, '执行方式 ' + String(df.mode?.length ?? 0)),
                      ),
                ),
              )
            }),
          ),
      syncResults == null
        ? null
        : h('div', { className: 'sw-form' },
          h('div', { className: 'sw-block-h' }, '同步结果'),
          ...syncResults.map((r) => h('div', { key: 'lsr-' + r.dir, className: 'sw-hint' },
            (r.ok ? '✓ ' : '✗ ') + (r.name != null && r.name !== '' ? r.name : r.dir) + '：' + (
              r.ok !== true
                ? String(r.error ?? '失败')
                : r.changed === false
                  ? (r.note != null && r.note !== '' ? r.note : '已是最新')
                  : '清提示词覆盖 ' + String(r.prompt ?? 0) + '、图产物 ' + String(r.figures ?? 0)
                    + '、默认技能 ' + String(r.skills ?? 0) + '、默认模型 ' + String(r.model ?? 0) + '、思考深度 ' + String(r.reasoningEffort ?? 0)
                    + '、开头提示词 ' + String(r.action ?? 0) + '、AI审查 ' + String(r.acceptance ?? 0)
                    + '、名称 ' + String(r.title ?? 0) + '、执行方式 ' + String(r.mode ?? 0)
                    + '（板子 v' + String(r.version ?? '?') + '）'))),
        ),
      syncErr === '' ? null : h('div', { className: 'sw-create-err sw-ed-err', role: 'alert' }, syncErr),
    ),
  )
}
