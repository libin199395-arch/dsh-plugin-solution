/**
 * 工作台操作弹层（添加/删除/移动/中止/暂停/合稿/恢复/阻塞重试/文件选择）（从 src/client/index.ts 第二阶段拆出）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { hasDshmFileLocationBridge, hasDshmFilePreviewBridge, invokeDshmFileLocation, invokeDshmFilePreview } from './dshm-file.js'
import { FORMAT_CHANGED_EVENT, notifyFormatChanged } from './doc-render.js'
import { Sheet, sizeText, type MaterialCard, type MatsItem, type RUnit } from './ui-shared.js'
import { MATERIAL_HOWS } from '../api.js'
import { highlightTokens, LIB_KIND_CLS, LIB_KIND_LABEL, type LibNodeKind } from './work-modals-add.js'

export { HISTORY_PRUNE_KEEP_COUNT, pickPrunableHistoryFiles } from './history-prune.js'
export {
  AbortModal,
  AddUnitModal,
  PauseModal,
  nextUnitId,
} from './work-modals-add.js'
export {
  AssembleSheet,
  MoveUnitModal,
  ReclaimModal,
  RetryBlockedModal,
} from './work-modals-assemble.js'

export function materialFileKind(name: string): { ico: string; label: string } {
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase()
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) return { ico: '🖼', label: '图片' }
  if (['doc', 'docx', 'wps', 'rtf'].includes(ext)) return { ico: '📄', label: 'Word' }
  if (['xls', 'xlsx', 'csv'].includes(ext)) return { ico: '📊', label: '表格' }
  if (['ppt', 'pptx'].includes(ext)) return { ico: '📑', label: '演示' }
  if (ext === 'pdf') return { ico: '📕', label: 'PDF' }
  if (['md', 'txt', 'log', 'json'].includes(ext)) return { ico: '🧾', label: '文本' }
  return { ico: '📦', label: ext === '' ? '文件' : ext.toUpperCase() }
}
/** 文件名里的版本号：`xxx-v2.png` 与旧 `xxx-2.png` → 2；时间戳（多位数字）不算版本，取 1 */
export function versionOfName(name: string): number {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const m = /^(.*)-v(\d{1,3})$/i.exec(stem) ?? /^(.*)-(\d{1,2})$/.exec(stem)
  if (m == null || m[1] === '') return 1
  const v = Number(m[2])
  return Number.isFinite(v) && v >= 1 ? v : 1
}
/** 路径归一（P8）：反斜杠转正斜杠 + 小写（Windows 文件名不分大小写） */
export function normPath(s: string): string {
  return s.replace(/\\/g, '/').toLowerCase()
}
/** 取路径最后一段（P8：`_源/输入/...` 旧兼容路径按 basename 认） */
export function baseNameOf(s: string): string {
  const v = normPath(s)
  const i = v.lastIndexOf('/')
  return i < 0 ? v : v.slice(i + 1)
}

/**
 * 附件卡片（v0.16.0）：节点补充内容（文件） / 补充内容（说明）历史 / 暂存区共用同一套外观 ——
 * 图片给缩略图（点开大图），其它给类型图标；名称、大小、版本徽标、来源（悬浮看完整信息）、右侧 ×。
 */
export function attCard(opts: {
  key?: string
  name: string
  bytes?: number
  url: string
  exists?: boolean
  version?: number
  source?: string
  tip?: string
  onPreview?: () => void
  onRemove?: () => void
}): unknown {
  const isImg = /\.(png|jpe?g|gif|webp|bmp)$/i.test(opts.name)
  const kind = materialFileKind(opts.name)
  const ver = opts.version ?? versionOfName(opts.name)
  return h('div', { className: 'sw-att' + (opts.exists === false ? ' miss' : ''), key: opts.key ?? opts.name, title: opts.tip ?? opts.name },
    isImg
      ? h('img', { className: 'sw-mat-thumb', src: opts.url, alt: opts.name, onClick: opts.onPreview })
      : h('span', { className: 'sw-mat-ico', title: kind.label }, kind.ico),
    h('span', { className: 'sw-att-b' },
      h('span', { className: 'sw-att-name', title: opts.name }, opts.name),
      h('span', { className: 'sw-att-meta' },
        [opts.bytes != null ? sizeText(opts.bytes) : '', opts.source ?? ''].filter((x) => x !== '').join(' · ')),
    ),
    ver > 1 ? h('span', { className: 'sw-mat-ver', title: '版本 v' + String(ver) }, 'v' + String(ver)) : null,
    opts.onRemove == null ? null : h('button', {
      className: 'sw-mat-x',
      title: '移除（只是不再挂在这个节点上，补充内容（文件）里的文件还在）',
      onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); opts.onRemove?.() },
    }, '×'),
  )
}
/** 目录里的一项（GET /unit/dir 的 entries） */
export type DirEntry = { name: string; path: string; isDir: boolean; bytes: number }

/**
 * 「补充内容（文件）」弹层（v0.17.7：固定素材库根目录，一个列表 + 关联 / 删除 / 全选）：
 *  - 素材库是**固定目录**，不是文件管理器：没有上一级、没有面包屑、不进入任何子目录；
 *    列表永远 = `<对话>\素材库` 根目录下的文件。子目录不显示、也不再解释"不列出 N 个"（老板：说明性文字不要）；
 *  - 右上角「打开目录」（POST /unit/open-dir，v0.17.7 起用 cmd start 激活窗口）；
 *  - 列表行只有 **复选框 + 类型图标 + 文件名 + 大小**；来源节点 / 版本 / 指纹只进 title 悬停提示；
 *  - 动作条：[全选] [已选 N 个] [共 N 个文件] …（右）[刷新] [删除] [关联到该节点 N 个]；未选中置灰。
 *    删除 = 移入 `素材库\_已删除`（二次确认「移入 素材库\_已删除，可在资源管理器中恢复」）；
 *    恢复**不做界面**（在资源管理器里拖回来）；关联 = POST /unit/import（how=素材库勾选）
 *    → 成功 toast + 关闭弹层并刷新。
 *  - 只用四个接口：GET /unit/dir（缺省 = 素材库根）、POST /unit/import、
 *    POST /unit/material/delete、POST /unit/open-dir；**不传任何子目录参数**。
 */
export function PickFilesModal(props: {
  dir: string
  unit: { id: string; title: string; materials?: MaterialCard[]; inputs?: string[] }
  /** true = 打开前 30 秒内出现过"空粘贴"，顶部给一行降级提示 */
  pasteHint?: boolean
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [library, setLibrary] = useState('')
  const [entries, setEntries] = useState<DirEntry[]>([])
  /** 台账（只用于行尾 title：来源节点 / 版本 / 指纹） */
  const [meta, setMeta] = useState<Record<string, MatsItem>>({})
  const [sel, setSel] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [hint, setHint] = useState('')
  /** 「打开目录」失败时：如实显示错误 + 路径，不假装成功 */
  const [openErr, setOpenErr] = useState('')
  const [openPath, setOpenPath] = useState('')
  const [truncated, setTruncated] = useState(false)
  /** 删除二次确认（一次确认整批） */
  const [confirmDel, setConfirmDel] = useState(false)

  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e))

  /**
   * 台账只用来给行补「来源 / 版本 / 指纹」的悬停提示。
   * 读不到不挡浏览与增删（列表本身走 /unit/dir）；但不会因此把错误说成成功。
   */
  const loadMeta = async (): Promise<void> => {
    try {
      const j = await apiGet<{ ok?: boolean; items?: MatsItem[] }>(API + '/unit/materials?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) return
      const m: Record<string, MatsItem> = {}
      for (const x of Array.isArray(j.items) ? j.items : []) m[x.name] = x
      setMeta(m)
    } catch { /* 悬停提示是附加信息 */ }
  }

  /**
   * 列「素材库」根目录：只走本插件 /unit/dir（不碰宿主 listDirectory）。
   * 不传 dir —— 参数留空时服务端按「素材库根」处理，且素材库还不存在会自动建出来；
   * 显式传 dir 反而会被当成"指定目录"，缺库时回 404。
   */
  const load = async (): Promise<void> => {
    setBusy(true); setErr(''); setHint(''); setOpenErr(''); setConfirmDel(false)
    setEntries([]); setSel({})
    try {
      const j = await apiGet<{
        ok?: boolean; error?: string; path?: string
        entries?: Array<{ name?: string; path?: string; isDir?: boolean; bytes?: number }>
        library?: string; truncated?: boolean
      }>(API + '/unit/dir?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
      setLibrary(String(j.library ?? ''))
      setTruncated(j.truncated === true)
      setEntries((Array.isArray(j.entries) ? j.entries : []).map((x) => ({
        name: String(x.name ?? ''), path: String(x.path ?? ''), isDir: x.isDir === true, bytes: Number(x.bytes ?? 0),
      })).filter((x) => x.name !== ''))
    } catch (e) {
      setErr(why(e))
    } finally {
      setBusy(false)
    }
  }

  // 首屏：固定落在素材库根（服务端缺省就是它；空库会在服务端建出来再回空清单）
  useEffect(() => { void load(); void loadMeta() }, [])

  /** 「打开目录」：POST /unit/open-dir（固定素材库根；越界/无 spawn 都如实回中文原因 + 路径） */
  const openDir = async (): Promise<void> => {
    // v0.17.7：不再用 busy 挡着 —— 列表还在读的时候点它也必须能开（以前 disabled/早退 = "点了没反应"）
    setOpenErr(''); setHint('')
    try {
      const j = await apiPost<{ ok?: boolean; path?: string; via?: string; error?: string }>(API + '/unit/open-dir', {
        dialog: props.dir,
        which: '素材库',
        clientBridge: hasDshmFileLocationBridge(),
      })
      const at = String(j.path ?? library)
      if (at !== '') setOpenPath(at)
      if (j.ok !== true) {
        const reason = String(j.error ?? '请求失败')
        setOpenErr(reason)
        props.toast('打不开资源管理器：' + reason + (at === '' ? '' : '（' + at + '）'))
        return
      }
      if (j.via === 'dshm-bridge') {
        const r = invokeDshmFileLocation(at)
        if (!r.ok) {
          setOpenErr(r.error)
          props.toast(r.error)
          return
        }
        props.toast('已在系统文件管理中定位：' + at)
        setTimeout(() => { if (!busy) void load() }, 1200)
        return
      }
      props.toast('已在资源管理器打开：' + at)
      // 打开后顺手刷一次列表（文件可能刚从资源管理器拖进去）
      setTimeout(() => { if (!busy) void load() }, 1200)
    } catch (e) {
      const reason = why(e)
      setOpenErr(reason)
      props.toast('打不开资源管理器：' + reason)
    }
  }

  /** 统一 POST：失败把服务端原因原样抛给界面（冲突 / 越界 / 文件不存在都不许静默） */
  const postJson = async (sub: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const j = await apiPost<Record<string, unknown>>(API + sub, { dialog: props.dir, ...body })
    if (j.ok !== true) throw new Error(String(j.error ?? '请求失败'))
    return j
  }

  /**
   * P8：已关联判定 —— inputs 里指向 素材库 的路径（大小写/斜杠归一）按 basename 认，
   * `_源/输入/...` 旧兼容路径同样按 basename 认；节点 materials 的 name 直接算已关联。
   * 只认这三类来源，别处同名文件不算「已关联」。
   */
  const linkedNames = ((): Set<string> => {
    const out = new Set<string>()
    for (const raw of props.unit.inputs ?? []) {
      const v = normPath(String(raw))
      if (v.startsWith('素材库/') || v.includes('/素材库/') || v.startsWith('_源/输入/')) out.add(baseNameOf(v))
    }
    for (const m of props.unit.materials ?? []) out.add(normPath(m.name))
    return out
  })()
  const isLinked = (name: string): boolean => linkedNames.has(normPath(name))

  /** 列表只列文件：子目录（含 _已删除）不进列表（v0.17.7 起也不再提示数量） */
  /** P8：未关联在前、已关联在后（组内保持名称序），关联完的文件自然沉底 */
  const fileRows = entries.filter((x) => !x.isDir).slice().sort((a, b) => {
    const la = isLinked(a.name) ? 1 : 0
    const lb = isLinked(b.name) ? 1 : 0
    if (la !== lb) return la - lb
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  })
  const unlinkedRows = fileRows.filter((x) => !isLinked(x.name))
  const linkedCount = fileRows.length - unlinkedRows.length
  // 已关联的行复选框 disabled，永远不进 chosen：「已选 N 个」只数未关联且被勾选的
  const chosenRows = unlinkedRows.filter((x) => sel[x.path] === true)
  const chosen = chosenRows.map((x) => x.path)
  const chosenNames = chosenRows.map((x) => x.name)
  const allSel = unlinkedRows.length > 0 && unlinkedRows.every((x) => sel[x.path] === true)
  const imported = new Set((props.unit.materials ?? []).map((m) => m.name))

  /** 删除：逐个走 /unit/material/delete（name 不许带路径分隔符）；部分失败也把失败名单列出来 */
  const doDelete = async (): Promise<void> => {
    const names = chosenNames
    if (names.length === 0) { setConfirmDel(false); return }
    setBusy(true); setErr(''); setHint('')
    const failed: string[] = []
    let moved = 0
    try {
      for (const name of names) {
        try { await postJson('/unit/material/delete', { name }); moved += 1 }
        catch (e) { failed.push(name + '：' + why(e)) }
      }
      await load()
      await loadMeta()
      await props.onDone()
      if (failed.length === 0) {
        props.toast('已移入 素材库\\_已删除 ' + String(moved) + ' 个（可在资源管理器中恢复）')
        setHint('已移入 素材库\\_已删除 ' + String(moved) + ' 个；要恢复就在资源管理器里把它拖回来。')
      } else {
        props.toast('删除完成：成功 ' + String(moved) + ' 个，失败 ' + String(failed.length) + ' 个')
        setErr('删除失败：\n' + failed.join('\n'))
      }
    } finally {
      setBusy(false)
      setConfirmDel(false)
    }
  }

  /** 关联：把选中的文件登记到当前节点（how=素材库勾选）；成功 toast + 关闭并刷新 */
  const doAdd = async (): Promise<void> => {
    if (chosen.length === 0) { setErr('先勾选要关联的文件'); return }
    setBusy(true); setErr(''); setHint('')
    let ok = false
    try {
      const j = await postJson('/unit/import', { id: props.unit.id, paths: chosen, how: MATERIAL_HOWS.library })
      const added = Array.isArray(j.added) ? j.added as string[] : []
      const failed = Array.isArray(j.failed) ? j.failed as string[] : []
      const dup = Array.isArray(j.duplicates) ? j.duplicates as string[] : []
      if (failed.length > 0) {
        setErr('关联失败：' + failed.join('；') + (added.length > 0 ? '\n已关联 ' + String(added.length) + ' 个' : ''))
        props.toast('关联完成：成功 ' + String(added.length) + ' 个，失败 ' + String(failed.length) + ' 个')
        await load()
        await loadMeta()
        // P6：刷新项目（补充内容（文件）记录立即出现），再留在弹层里显示失败原因
        await props.onDone()
        return
      }
      props.toast('已关联 ' + String(added.length) + ' 个到「' + props.unit.id + '」' + (dup.length > 0 ? '（' + String(dup.length) + ' 个同内容复用）' : ''))
      // P6：先等 /state 回来再关弹层 —— 关掉的那一刻补充内容（文件）记录就已经在聊天窗口里
      await props.onDone()
      ok = true
    } catch (e) {
      setErr('关联失败：' + why(e))
    } finally {
      setBusy(false)
    }
    if (ok) props.onClose()
  }

  /** 行悬停提示：来源节点 / 版本 / 指纹 / 是否已挂在本节点（不占列） */
  const tipFor = (x: DirEntry): string => {
    const kind = materialFileKind(x.name)
    const item = meta[x.name]
    const version = item?.version ?? versionOfName(x.name)
    const lines = [x.path, kind.label + ' · ' + sizeText(x.bytes)]
    if (item != null) {
      lines.push('版本 v' + String(version) + ((item.versions ?? []).length > 1 ? '（共 ' + String(item.versions.length) + ' 版）' : ''))
      const src = (item.sources ?? []).map((s) => s.nodeId + (s.at === '' ? '' : ' @' + s.at))
      lines.push('来源节点：' + (src.length === 0 ? '索引里没有来源记录' : src.join('、')))
      const sha = typeof item.sha1 === 'string' ? item.sha1 : ''
      if (sha !== '') lines.push('指纹：' + sha.slice(0, 10))
      if ((item.duplicates ?? []).length > 0) lines.push('同内容副本：' + String(item.duplicates.length) + ' 份')
    } else {
      lines.push('版本 v' + String(version))
      lines.push('来源节点：索引里没有这条记录')
    }
    if (imported.has(x.name)) lines.push('已导入到本节点')
    return lines.join('\n')
  }

  return h(Sheet, {
    title: '附件管理',
    // v0.17.7：副标题只留节点标题，去掉 s004 这类节点编号（老板：去掉节点编号）
    sub: props.unit.title,
    onClose: props.onClose,
    // 右上角「打开目录」（v0.17.7：不再跟着列表 loading 一起置灰 —— 那是"点了没反应"的主因）
    headAction: h('button', {
      className: 'sw-mat-open',
      title: '用资源管理器打开附件目录（把文件拖进去，回来点「刷新」）',
      onClick: () => { void openDir() },
    }, '打开目录'),
  },
    h('div', { className: 'sw-form' },
      // 粘贴被宿主吞掉时的降级说明（按路径导入已删，改指「打开目录」）
      props.pasteHint === true
        ? h('div', { className: 'sw-pathhint' }, '粘贴没有反应的话，点右上角「打开目录」把文件放进附件目录，回来点「刷新」，再勾选「关联到该节点」。')
        : null,
      hint === '' ? null : h('div', { className: 'sw-form-hint' }, hint),
      openErr === '' ? null : h('div', { className: 'sw-form-warn' },
        '没法自动打开资源管理器：' + openErr + '。请手动打开这个目录（可复制）：',
        h('div', { className: 'sw-path', style: { marginTop: '4px' } },
          openPath === '' ? (library === '' ? props.dir : library) : openPath),
      ),
      truncated ? h('div', { className: 'sw-form-hint' }, '附件目录里超过 300 项，只列了前 300 个；用「打开目录」在资源管理器里看全部。') : null,
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      // 动作条（v0.17.7）：[全选] [已选 N 个] [共 N 个文件 · 已关联 M 个] …（右）[刷新] [删除] [关联到该节点 N 个]
      h('div', { className: 'sw-mat-bar' },
        // P8：全选只勾未关联的（已关联的复选框 disabled）
        h('label', { className: 'sw-mat-all', title: '全选未关联的文件；再点一次取消' },
          h('input', {
            type: 'checkbox', checked: allSel, disabled: busy || unlinkedRows.length === 0,
            onChange: () => {
              if (allSel) { setSel({}); return }
              const m: Record<string, boolean> = {}
              for (const f of unlinkedRows) m[f.path] = true
              setSel(m)
            },
          }),
          h('span', null, '全选'),
        ),
        // 已选紧跟全选（老板：放到全选右侧，不要图标）
        h('span', { className: 'sw-mat-sel' }, '已选 ' + String(chosen.length) + ' 个'),
        // P8：统计里带「已关联 M 个」，一眼知道还差几个
        h('span', { className: 'sw-mat-cnt' }, fileRows.length === 0
          ? '附件目录里没有可关联的文件'
          : '共 ' + String(fileRows.length) + ' 个文件 · 已关联 ' + String(linkedCount) + ' 个'),
        h('span', { className: 'sw-grow' }),
        h('button', {
          className: 'sw-btn', disabled: busy,
          title: '重新读取附件目录（在资源管理器里放完文件后点它）',
          onClick: () => { void load() },
        }, busy ? '刷新中…' : '刷新'),
        h('div', { className: 'sw-mat-acts' },
          confirmDel
            ? [
              h('span', { className: 'sw-mat-warn', key: 'w' }, '移入 素材库\\_已删除，可在资源管理器中恢复（' + String(chosen.length) + ' 个）'),
              h('button', {
                className: 'sw-btn', key: 'ok', disabled: busy,
                onClick: () => { void doDelete() },
              }, busy ? '删除中…' : '确认删除'),
              h('button', { className: 'sw-btn', key: 'no', onClick: () => setConfirmDel(false) }, '取消'),
            ]
            : [
              h('button', {
                className: 'sw-btn', key: 'd',
                disabled: busy || chosen.length === 0,
                title: chosen.length === 0 ? '先勾选要删除的文件' : '移入 素材库\\_已删除，可在资源管理器中恢复',
                onClick: () => setConfirmDel(true),
              }, '删除'),
              h('button', {
                className: 'sw-btn pri', key: 'a',
                // P8：没有未关联的文件时禁用，并在 title 里说清（不静默）
                disabled: busy || chosen.length === 0 || unlinkedRows.length === 0,
                title: unlinkedRows.length === 0
                  ? '都关联过了'
                  : (chosen.length === 0 ? '先勾选要关联的文件' : '把选中的文件关联到当前节点（派工时随提示词一起发给该节点的子代理）'),
                onClick: () => { void doAdd() },
              }, busy ? '处理中…' : '关联到该节点 ' + String(chosen.length) + ' 个'),
            ],
        ),
      ),
      // 列表：只有附件目录根目录的文件（复选框 / 图标 / 名称 / 大小）
      fileRows.length === 0
        ? (busy
          ? h('div', { className: 'sw-dim', style: { padding: '10px 0' } }, '正在读取附件目录…')
          : h('div', { className: 'sw-empty' },
            h('div', { className: 'sw-empty-t' }, '附件目录里还没有文件'),
            h('div', { className: 'sw-empty-b' }, '点右上角「打开目录」把文件放进来，再点「刷新」。'),
            h('div', { className: 'sw-empty-act' },
              h('button', { className: 'sw-btn pri', disabled: busy, onClick: () => { void openDir() } }, '打开目录'),
              h('button', { className: 'sw-btn', disabled: busy, onClick: () => { void load() } }, '刷新'),
            )))
        : h('div', { className: 'sw-pick sw-mat-list' }, ...fileRows.map((x) => {
          // P8：每行带关联状态徽标；已关联的行复选框 checked + disabled（重复关联不会新增文件）
          const linked = isLinked(x.name)
          const rowTip = (linked
            ? '状态：已关联\n已关联到本节点；重复关联不会新增文件\n'
            : '状态：未关联\n') + tipFor(x)
          return h('label', { className: 'sw-pick-row sw-mat-row' + (linked ? ' linked' : ''), key: 'f:' + x.path, title: rowTip },
            h('input', {
              type: 'checkbox', checked: linked || sel[x.path] === true, disabled: busy || linked,
              onChange: (e: { target: { checked: boolean } }) => setSel((m) => ({ ...m, [x.path]: e.target.checked })),
            }),
            h('span', { className: 'sw-pick-ico' }, materialFileKind(x.name).ico),
            h('span', { className: 'sw-pick-name' }, x.name),
            h('span', { className: linked ? 'sw-mat-linked' : 'sw-mat-unlinked' }, linked ? '已关联' : '未关联'),
            h('span', { className: 'sw-mat-size' }, sizeText(x.bytes)),
          )
        })),
    ),
  )
}

/**
 * 统一从项目移除弹窗（2026-12-05 重构，对齐 AddUnitModal 节点库口径与可搜索 Combobox）：
 *  - 顶部明确口径：仅从当前项目中移除，不会删除节点库里的节点定义；
 *  - 顶部用 .sw-seg 切换「删除节点 | 删除章」，支持全部非章节点（含表单类）；
 *  - 两个选择器均使用可搜索 Combobox（标题/ID/章节编号/所属章实时过滤，↑/↓/Enter/Esc，一键清空）；
 *  - 选中目标后实时基于 units.deps 与 nodes.parent 预览影响面：doing 阻断、下游依赖列表 + 显式解除依赖开关。
 */
export function RemoveModal(props: {
  dir: string
  selectedUnit: { id: string; title: string } | null
  deletableUnits: Array<{ id: string; title: string }>
  modules: Array<{ id: string; title: string; parent?: string | null }>
  nodes: Array<{ id: string; parent?: string | null; type?: string; title: string; status?: string }>
  units?: RUnit[]
  headingNums?: Record<string, string>
  /** 2026-11-26：右键菜单直达删除弹窗时的预填项（未传时保持原默认行为） */
  initialKind?: 'unit' | 'module'
  initialUnitId?: string
  initialModId?: string
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const unitList = props.units ?? []
  const unitById = new Map(unitList.map((u) => [u.id, u]))
  const nodeById = new Map(props.nodes.map((n) => [n.id, n]))
  const modById = new Map(props.modules.map((m) => [m.id, m]))
  const headingNums = props.headingNums ?? {}

  /** 节点形态（对齐节点库口径：生成类 / 固定模板 / 表单类） */
  const unitKindOf = (u: RUnit | undefined): LibNodeKind => {
    if (u == null) return 'generated'
    if (u.form != null || u.mode === 'question' || u.waitsHuman === true) return 'form'
    if (u.mode === 'fixed') return 'fixed'
    return 'generated'
  }

  /** 节点当前状态标签 */
  const unitStatusMeta = (id: string, kind: LibNodeKind): { text: string; cls: string; doing: boolean } => {
    const u = unitById.get(id)
    const st = u?.status ?? nodeById.get(id)?.status ?? ''
    if (st === 'doing') return { text: '生成中', cls: 'doing', doing: true }
    if (u?.confirmed === true) return { text: '已确认', cls: 'ok', doing: false }
    if (st === 'done') return { text: kind === 'form' ? '已填写' : '已生成', cls: 'done', doing: false }
    if (st === 'canceled') return { text: '已取消', cls: '', doing: false }
    if (st === 'blocked') return { text: '已暂停', cls: 'warn', doing: false }
    return { text: kind === 'form' ? '待填写' : '待生成', cls: '', doing: false }
  }

  /** 所属章路径（父章 / 子章） */
  const chapterPathOf = (parentId: string | null | undefined): string => {
    if (parentId == null || parentId === '') return ''
    const parts: string[] = []
    const seen = new Set<string>()
    let cur: string | null | undefined = parentId
    while (cur != null && cur !== '' && !seen.has(cur)) {
      seen.add(cur)
      const m = modById.get(cur)
      if (m == null) break
      parts.unshift(m.title)
      cur = m.parent
    }
    return parts.join(' / ')
  }

  const formatItemLabel = (id: string, title: string): string => {
    const num = headingNums[id] ?? ''
    return (num !== '' ? num + ' ' : '') + title + '（' + id + '）'
  }

  /** 某个模块下（含子章）的节点总数 */
  const countUnder = (id: string): number => {
    const kids = props.nodes.filter((n) => n.parent === id)
    return kids.length + kids.filter((k) => k.type === 'module').reduce((s, k) => s + countUnder(k.id), 0)
  }

  /** 收集某节点/章及其全部后代（与后端 removeUnit 同一 BFS 口径） */
  const subtreeInfo = (rootId: string): {
    allIds: Set<string>
    subModCount: number
    unitCount: number
    doingNodes: Array<{ id: string; title: string }>
  } => {
    const queue: string[] = [rootId]
    const allIds = new Set<string>([rootId])
    for (let i = 0; i < queue.length; i++) {
      const cur = queue[i]
      for (const n of props.nodes) {
        if (n.parent === cur && !allIds.has(n.id)) {
          allIds.add(n.id)
          queue.push(n.id)
        }
      }
    }
    let subModCount = 0
    let unitCount = 0
    const doingNodes: Array<{ id: string; title: string }> = []
    for (const id of queue) {
      const n = nodeById.get(id)
      const u = unitById.get(id)
      if (id !== rootId) {
        if (n?.type === 'module') subModCount += 1
        else unitCount += 1
      }
      if ((u?.status ?? n?.status) === 'doing') {
        doingNodes.push({ id, title: u?.title ?? n?.title ?? id })
      }
    }
    return { allIds, subModCount, unitCount, doingNodes }
  }

  /** 计算外部下游依赖列表 */
  const dependentsOf = (goneIds: Set<string>): Array<{ id: string; title: string; num: string }> => {
    const out: Array<{ id: string; title: string; num: string }> = []
    for (const u of unitList) {
      if (goneIds.has(u.id)) continue
      const deps = Array.isArray(u.deps) ? u.deps : []
      if (deps.some((d) => goneIds.has(d))) {
        out.push({ id: u.id, title: u.title, num: headingNums[u.id] ?? '' })
      }
    }
    return out
  }

  /** 模块树顺序（缩进 + └） */
  const moduleTree = (() => {
    const kids = new Map<string, Array<{ id: string; title: string; parent?: string | null }>>()
    const roots: Array<{ id: string; title: string; parent?: string | null }> = []
    for (const m of props.modules) {
      const pid = m.parent ?? null
      if (pid != null && pid !== '' && pid !== m.id && modById.has(pid)) {
        const arr = kids.get(pid) ?? []
        arr.push(m)
        kids.set(pid, arr)
      } else roots.push(m)
    }
    const out: Array<{ id: string; title: string; parent?: string | null; depth: number }> = []
    const seen = new Set<string>()
    const walk = (m: { id: string; title: string; parent?: string | null }, depth: number): void => {
      if (seen.has(m.id)) return
      seen.add(m.id)
      out.push({ id: m.id, title: m.title, parent: m.parent, depth })
      for (const c of kids.get(m.id) ?? []) walk(c, depth + 1)
    }
    for (const r of roots) walk(r, 0)
    for (const m of props.modules) walk(m, 0)
    return out
  })()

  const initUnitId = props.initialUnitId ?? props.selectedUnit?.id ?? ''
  const initModId = props.initialModId ?? ''
  const initUnitObj = initUnitId !== ''
    ? (props.selectedUnit != null && props.selectedUnit.id === initUnitId
      ? props.selectedUnit
      : props.deletableUnits.find((u) => u.id === initUnitId) ?? null)
    : null
  const initModObj = initModId !== '' ? (props.modules.find((m) => m.id === initModId) ?? null) : null

  const [kind, setKind] = useState<'unit' | 'module'>(() => props.initialKind ?? (props.selectedUnit != null ? 'unit' : 'module'))
  const [unitId, setUnitId] = useState(() => props.initialUnitId ?? props.selectedUnit?.id ?? '')
  const [unitQuery, setUnitQuery] = useState(() => (initUnitObj != null ? formatItemLabel(initUnitObj.id, initUnitObj.title) : ''))
  const [modId, setModId] = useState(() => props.initialModId ?? '')
  const [modQuery, setModQuery] = useState(() => (initModObj != null ? formatItemLabel(initModObj.id, initModObj.title) : ''))
  const [comboOpen, setComboOpen] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const [unlinkDeps, setUnlinkDeps] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const comboRef = useRef<HTMLDivElement | null>(null)
  const comboInputRef = useRef<HTMLInputElement | null>(null)
  const optRefs = useRef<Array<HTMLButtonElement | null>>([])

  const targetUnit = (props.selectedUnit != null && props.selectedUnit.id === unitId
    ? props.selectedUnit
    : props.deletableUnits.find((u) => u.id === unitId)) ?? null
  const targetMod = props.modules.find((m) => m.id === modId) ?? null

  // 点击 Combobox 外部收起下拉
  useEffect(() => {
    if (!comboOpen) return
    const onDown = (e: MouseEvent): void => {
      const el = comboRef.current
      if (el != null && !el.contains(e.target as Node)) setComboOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [comboOpen])

  // 构造节点可搜索项
  const unitItems = props.deletableUnits.map((u) => {
    const ru = unitById.get(u.id)
    const rn = nodeById.get(u.id)
    const num = headingNums[u.id] ?? ''
    const kindTag = unitKindOf(ru)
    const st = unitStatusMeta(u.id, kindTag)
    const parentPath = chapterPathOf(rn?.parent)
    const display = formatItemLabel(u.id, u.title)
    return { id: u.id, title: u.title, num, kindTag, st, parentPath, display }
  })

  // 构造章可搜索项
  const modItems = moduleTree.map((m) => {
    const num = headingNums[m.id] ?? ''
    const sub = subtreeInfo(m.id)
    const parentPath = chapterPathOf(m.parent)
    const display = formatItemLabel(m.id, m.title)
    return {
      id: m.id,
      title: m.title,
      depth: m.depth,
      num,
      subModCount: sub.subModCount,
      unitCount: sub.unitCount,
      totalCount: countUnder(m.id),
      parentPath,
      display,
    }
  })

  // 当输入框内容正好等于当前已选项标签时，展开下拉展示全量列表方便直接改选
  const selectedUnitDisplay = targetUnit != null ? formatItemLabel(targetUnit.id, targetUnit.title) : ''
  const selectedModDisplay = targetMod != null ? formatItemLabel(targetMod.id, targetMod.title) : ''
  const unitTokens = targetUnit != null && unitQuery === selectedUnitDisplay
    ? []
    : unitQuery.trim().toLowerCase().split(/\s+/).filter((t) => t !== '')
  const modTokens = targetMod != null && modQuery === selectedModDisplay
    ? []
    : modQuery.trim().toLowerCase().split(/\s+/).filter((t) => t !== '')

  const filteredUnits = unitTokens.length === 0
    ? unitItems
    : unitItems.filter((it) => {
      const hay = (it.num + ' ' + it.title + ' ' + it.id + ' ' + it.parentPath + ' ' + LIB_KIND_LABEL[it.kindTag] + ' ' + it.st.text).toLowerCase()
      return unitTokens.every((tk) => hay.includes(tk))
    })

  const filteredMods = modTokens.length === 0
    ? modItems
    : modItems.filter((it) => {
      const hay = (it.num + ' ' + it.title + ' ' + it.id + ' ' + it.parentPath).toLowerCase()
      return modTokens.every((tk) => hay.includes(tk))
    })

  const activeListLen = kind === 'unit' ? filteredUnits.length : filteredMods.length

  useEffect(() => {
    setActiveIdx(0)
  }, [kind, unitQuery, modQuery, props.deletableUnits.length, props.modules.length])

  useEffect(() => {
    if (!comboOpen) return
    const el = optRefs.current[activeIdx]
    if (el != null && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIdx, comboOpen])

  // 实时影响面计算
  const targetUnitItem = targetUnit != null ? (unitItems.find((x) => x.id === targetUnit.id) ?? null) : null
  const targetModItem = targetMod != null ? (modItems.find((x) => x.id === targetMod.id) ?? null) : null
  const unitSub = targetUnit != null ? subtreeInfo(targetUnit.id) : null
  const modSub = targetMod != null ? subtreeInfo(targetMod.id) : null
  const unitDependents = unitSub != null ? dependentsOf(unitSub.allIds) : []
  const modDependents = modSub != null ? dependentsOf(modSub.allIds) : []

  const doingNodes = kind === 'unit' ? (unitSub?.doingNodes ?? []) : (modSub?.doingNodes ?? [])
  const activeDependents = kind === 'unit' ? unitDependents : modDependents
  const blockedByDoing = doingNodes.length > 0
  const needsUnlink = activeDependents.length > 0

  const canSubmit = (kind === 'unit' ? targetUnit != null : targetMod != null)
    && !blockedByDoing
    && (!needsUnlink || unlinkDeps)

  const switchKind = (next: 'unit' | 'module'): void => {
    setKind(next)
    setComboOpen(false)
    setUnlinkDeps(false)
    setErr('')
  }

  const pickUnit = (it: { id: string; display: string }): void => {
    setUnitId(it.id)
    setUnitQuery(it.display)
    setComboOpen(false)
    setUnlinkDeps(false)
    setErr('')
  }

  const pickMod = (it: { id: string; display: string }): void => {
    setModId(it.id)
    setModQuery(it.display)
    setComboOpen(false)
    setUnlinkDeps(false)
    setErr('')
  }

  const submit = async (): Promise<void> => {
    if (busy || !canSubmit) return
    if (kind === 'unit') {
      if (targetUnit == null) return
      setBusy(true); setErr('')
      try {
        const payload: Record<string, unknown> = {
          dialog: props.dir, project: props.dir, id: targetUnit.id,
        }
        if (unitDependents.length > 0 && unlinkDeps) payload.force = true
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/remove', payload)
        if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
        await props.onDone()
        props.toast('已从项目移除节点 ' + targetUnit.id
          + (unitDependents.length > 0 && unlinkDeps ? '（已解除 ' + String(unitDependents.length) + ' 处下游引用）' : ''))
        props.onClose()
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e))
      } finally {
        setBusy(false)
      }
      return
    }
    if (targetMod == null) return
    setBusy(true); setErr('')
    try {
      // force：连同章下的节/子章一起移除（非 force 会被「模块下还有 N 个单元」拒掉）
      const j = await apiPost<{ ok?: boolean; error?: string; removed?: string[] }>(API + '/unit/remove', {
        dialog: props.dir, project: props.dir, id: targetMod.id, force: true,
      })
      if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
      await props.onDone()
      props.toast('已从项目移除章 ' + targetMod.id + (Array.isArray(j.removed) && j.removed.length > 1 ? '（连带 ' + String(j.removed.length - 1) + ' 个单元）' : ''))
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /** 渲染下游影响节点列表（最多展示前 5 个 + 「等 N 个」） */
  const renderImpactBlock = (): unknown => {
    if (kind === 'unit' && targetUnit == null) {
      return h('div', { key: 'h', className: 'sw-hint' },
        props.deletableUnits.length === 0 ? '当前项目没有可移除的节点。' : '请先搜索并选择要从项目移除的节点，或切换到「删除章」。')
    }
    if (kind === 'module' && targetMod == null) {
      return h('div', { key: 'h', className: 'sw-hint' },
        props.modules.length === 0 ? '当前项目没有可移除的章。' : '请先搜索并选择要从项目移除的章。')
    }
    if (blockedByDoing) {
      const names = doingNodes.slice(0, 3).map((d) => d.title + '（' + d.id + '）').join('、')
      return h('div', { key: 'blk', className: 'sw-rm-block' },
        kind === 'unit'
          ? '正在生成中，请先中止后再删除。'
          : ('该章下有 ' + String(doingNodes.length) + ' 个节点正在生成中（' + names + (doingNodes.length > 3 ? ' 等' : '') + '），请先中止后再删除。'))
    }

    const parts: unknown[] = []
    if (kind === 'module' && targetModItem != null) {
      const cText = targetModItem.totalCount === 0
        ? '该章下暂无子章或节点，将直接从当前项目移除。'
        : ('将一并从当前项目移除该章下的 '
          + (targetModItem.subModCount > 0 ? String(targetModItem.subModCount) + ' 个子章、' : '')
          + String(targetModItem.unitCount) + ' 个节点。')
      parts.push(h('div', { key: 'cas', className: targetModItem.totalCount > 0 ? 'sw-rm-impact-h' : 'sw-hint' }, cText))
    }

    if (activeDependents.length > 0) {
      const shown = activeDependents.slice(0, 5)
      const rest = activeDependents.length - shown.length
      parts.push(
        h('div', { key: 'deph', className: 'sw-rm-impact-h' },
          kind === 'unit'
            ? ('有 ' + String(activeDependents.length) + ' 个下游节点依赖此节点：')
            : ('有 ' + String(activeDependents.length) + ' 个章外下游节点依赖本章下的节点：')),
        h('ul', { key: 'depl', className: 'sw-rm-deps' },
          ...shown.map((d) => h('li', { key: d.id },
            (d.num !== '' ? d.num + ' ' : '') + d.title + '（' + d.id + '）')),
          rest > 0 ? h('li', { key: 'more' }, '等 ' + String(activeDependents.length) + ' 个节点') : null,
        ),
        h('label', { key: 'depc', className: 'sw-rm-check' },
          h('input', {
            type: 'checkbox',
            checked: unlinkDeps,
            onChange: (e: { target: { checked: boolean } }) => { setUnlinkDeps(e.target.checked); setErr('') },
          }),
          h('span', null, '同时解除以上下游节点的引用关系并删除'),
        ),
      )
    } else if (kind === 'unit') {
      parts.push(h('div', { key: 'okh', className: 'sw-hint' }, '无其他节点依赖此节点，可直接从当前项目移除。'))
    }

    if (activeDependents.length > 0 || (kind === 'module' && targetModItem != null && targetModItem.totalCount > 0)) {
      return h('div', { key: 'imp', className: 'sw-rm-impact' }, ...parts)
    }
    return parts
  }

  return h(Sheet, {
    title: '从项目移除',
    sub: kind === 'unit'
      ? (targetUnit != null ? formatItemLabel(targetUnit.id, targetUnit.title) : '选择要从当前项目移除的节点')
      : (targetMod != null ? formatItemLabel(targetMod.id, targetMod.title) : '选择要从当前项目移除的章'),
    onClose: props.onClose,
  },
    h('div', { className: 'sw-form' },
      h('div', { className: 'sw-rm-note' }, '仅从当前项目中移除，不会删除节点库里的节点定义；后续可随时在「添加」中重新选用。'),
      h('div', { className: 'sw-seg sw-modal-seg', role: 'group', 'aria-label': '删除类型' },
        h('button', {
          type: 'button',
          className: kind === 'unit' ? 'on' : undefined,
          onClick: () => switchKind('unit'),
        }, '删除节点'),
        h('button', {
          type: 'button',
          className: kind === 'module' ? 'on' : undefined,
          onClick: () => switchKind('module'),
        }, '删除章'),
      ),
      kind === 'unit'
        ? [
          h('div', { key: 'u', className: 'sw-form-row' },
            h('span', null, props.selectedUnit != null && props.selectedUnit.id === unitId ? '当前选中节点（可搜索改选）' : '选择要移除的节点'),
            h('div', { className: 'sw-combo', ref: comboRef },
              h('div', { className: 'sw-combo-inwrap' },
                h('input', {
                  ref: comboInputRef,
                  className: 'sw-input sw-combo-in',
                  role: 'combobox',
                  'aria-expanded': comboOpen,
                  'aria-autocomplete': 'list',
                  placeholder: props.deletableUnits.length === 0 ? '当前项目没有可移除的节点' : '搜索标题 / 编号 / ID / 所属章 / 形态…',
                  value: unitQuery,
                  disabled: props.deletableUnits.length === 0,
                  onFocus: () => setComboOpen(true),
                  onInput: (e: { target: { value: string } }) => {
                    setUnitQuery(e.target.value)
                    setComboOpen(true)
                    if (unitId !== '') { setUnitId(''); setUnlinkDeps(false) }
                    setErr('')
                  },
                  onKeyDown: (e: KeyboardEvent) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      if (!comboOpen) { setComboOpen(true); return }
                      if (activeListLen > 0) setActiveIdx((i) => (i + 1) % activeListLen)
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      if (!comboOpen) { setComboOpen(true); return }
                      if (activeListLen > 0) setActiveIdx((i) => (i - 1 + activeListLen) % activeListLen)
                    } else if (e.key === 'Enter') {
                      if (!comboOpen) return
                      e.preventDefault()
                      const cand = filteredUnits[activeIdx]
                      if (cand != null) pickUnit(cand)
                    } else if (e.key === 'Escape') {
                      if (comboOpen) {
                        e.preventDefault()
                        e.stopPropagation()
                        setComboOpen(false)
                      }
                    }
                  },
                }),
                unitQuery !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-combo-clr',
                    'aria-label': '清空重选',
                    title: '清空重选',
                    onClick: () => {
                      setUnitQuery('')
                      setUnitId('')
                      setUnlinkDeps(false)
                      setErr('')
                      setComboOpen(true)
                      comboInputRef.current?.focus()
                    },
                  }, '×')
                  : null,
              ),
              comboOpen
                ? h('div', { className: 'sw-combo-menu', role: 'listbox' },
                  filteredUnits.length === 0
                    ? h('div', { className: 'sw-combo-empty' }, '没有匹配的节点')
                    : h('div', { className: 'sw-combo-list' },
                      ...filteredUnits.map((it, idx) => h('button', {
                        key: it.id,
                        ref: (el: HTMLButtonElement | null) => { optRefs.current[idx] = el },
                        type: 'button',
                        role: 'option',
                        'aria-selected': unitId === it.id,
                        className: 'sw-combo-opt' + (idx === activeIdx ? ' act' : '') + (unitId === it.id ? ' sel' : ''),
                        onMouseEnter: () => setActiveIdx(idx),
                        onClick: () => pickUnit(it),
                      },
                        h('div', { className: 'sw-combo-top' },
                          h('span', { className: 'sw-combo-title' },
                            highlightTokens((it.num !== '' ? it.num + ' ' : '') + it.title, unitTokens)),
                          h('span', { className: 'sw-combo-id' }, highlightTokens(it.id, unitTokens)),
                          h('span', { className: 'sw-combo-badge ' + LIB_KIND_CLS[it.kindTag] }, LIB_KIND_LABEL[it.kindTag]),
                          h('span', { className: 'sw-rm-st' + (it.st.cls !== '' ? ' ' + it.st.cls : '') }, it.st.text),
                        ),
                        it.parentPath !== ''
                          ? h('div', { className: 'sw-combo-sub' }, '所属章：', highlightTokens(it.parentPath, unitTokens))
                          : null,
                      )),
                    ),
                )
                : null,
            ),
          ),
          targetUnitItem != null
            ? h('div', { key: 'sum', className: 'sw-lib-sum' },
              h('span', { className: 'sw-lib-sum-id' },
                (targetUnitItem.num !== '' ? targetUnitItem.num + ' ' : '') + targetUnitItem.title),
              h('span', { className: 'sw-combo-id' }, targetUnitItem.id),
              h('span', { className: 'sw-combo-badge ' + LIB_KIND_CLS[targetUnitItem.kindTag] }, LIB_KIND_LABEL[targetUnitItem.kindTag]),
              h('span', { className: 'sw-rm-st' + (targetUnitItem.st.cls !== '' ? ' ' + targetUnitItem.st.cls : '') }, targetUnitItem.st.text),
              targetUnitItem.parentPath !== ''
                ? h('span', { className: 'sw-lib-sum-meta' }, '所属章：' + targetUnitItem.parentPath)
                : null,
            )
            : null,
          renderImpactBlock(),
        ]
        : [
          h('div', { key: 'm', className: 'sw-form-row' },
            h('span', null, '选择要移除的章'),
            h('div', { className: 'sw-combo', ref: comboRef },
              h('div', { className: 'sw-combo-inwrap' },
                h('input', {
                  ref: comboInputRef,
                  className: 'sw-input sw-combo-in',
                  role: 'combobox',
                  'aria-expanded': comboOpen,
                  'aria-autocomplete': 'list',
                  placeholder: props.modules.length === 0 ? '当前项目没有可移除的章' : '搜索章标题 / 编号 / ID / 上级章…',
                  value: modQuery,
                  disabled: props.modules.length === 0,
                  onFocus: () => setComboOpen(true),
                  onInput: (e: { target: { value: string } }) => {
                    setModQuery(e.target.value)
                    setComboOpen(true)
                    if (modId !== '') { setModId(''); setUnlinkDeps(false) }
                    setErr('')
                  },
                  onKeyDown: (e: KeyboardEvent) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      if (!comboOpen) { setComboOpen(true); return }
                      if (activeListLen > 0) setActiveIdx((i) => (i + 1) % activeListLen)
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      if (!comboOpen) { setComboOpen(true); return }
                      if (activeListLen > 0) setActiveIdx((i) => (i - 1 + activeListLen) % activeListLen)
                    } else if (e.key === 'Enter') {
                      if (!comboOpen) return
                      e.preventDefault()
                      const cand = filteredMods[activeIdx]
                      if (cand != null) pickMod(cand)
                    } else if (e.key === 'Escape') {
                      if (comboOpen) {
                        e.preventDefault()
                        e.stopPropagation()
                        setComboOpen(false)
                      }
                    }
                  },
                }),
                modQuery !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-combo-clr',
                    'aria-label': '清空重选',
                    title: '清空重选',
                    onClick: () => {
                      setModQuery('')
                      setModId('')
                      setUnlinkDeps(false)
                      setErr('')
                      setComboOpen(true)
                      comboInputRef.current?.focus()
                    },
                  }, '×')
                  : null,
              ),
              comboOpen
                ? h('div', { className: 'sw-combo-menu', role: 'listbox' },
                  filteredMods.length === 0
                    ? h('div', { className: 'sw-combo-empty' }, '没有匹配的章')
                    : h('div', { className: 'sw-combo-list' },
                      ...filteredMods.map((it, idx) => {
                        const prefix = it.depth > 0 ? '　'.repeat(it.depth) + '└ ' : ''
                        const countBadge = it.totalCount === 0
                          ? '空章'
                          : ((it.subModCount > 0 ? '子章 ' + String(it.subModCount) + ' · ' : '') + '节点 ' + String(it.unitCount))
                        return h('button', {
                          key: it.id,
                          ref: (el: HTMLButtonElement | null) => { optRefs.current[idx] = el },
                          type: 'button',
                          role: 'option',
                          'aria-selected': modId === it.id,
                          className: 'sw-combo-opt' + (idx === activeIdx ? ' act' : '') + (modId === it.id ? ' sel' : ''),
                          onMouseEnter: () => setActiveIdx(idx),
                          onClick: () => pickMod(it),
                        },
                          h('div', { className: 'sw-combo-top' },
                            h('span', { className: 'sw-combo-title' },
                              prefix,
                              highlightTokens((it.num !== '' ? it.num + ' ' : '') + it.title, modTokens)),
                            h('span', { className: 'sw-combo-id' }, highlightTokens(it.id, modTokens)),
                            h('span', { className: 'sw-combo-badge' }, countBadge),
                          ),
                          it.parentPath !== ''
                            ? h('div', { className: 'sw-combo-sub' }, '上级章：', highlightTokens(it.parentPath, modTokens))
                            : null,
                        )
                      }),
                    ),
                )
                : null,
            ),
          ),
          targetModItem != null
            ? h('div', { key: 'sum', className: 'sw-lib-sum' },
              h('span', { className: 'sw-lib-sum-id' },
                (targetModItem.num !== '' ? targetModItem.num + ' ' : '') + targetModItem.title),
              h('span', { className: 'sw-combo-id' }, targetModItem.id),
              h('span', { className: 'sw-combo-badge' },
                targetModItem.totalCount === 0
                  ? '空章'
                  : ('含 ' + (targetModItem.subModCount > 0 ? String(targetModItem.subModCount) + ' 个子章、' : '') + String(targetModItem.unitCount) + ' 个节点')),
              targetModItem.parentPath !== ''
                ? h('span', { className: 'sw-lib-sum-meta' }, '上级章：' + targetModItem.parentPath)
                : null,
            )
            : null,
          renderImpactBlock(),
        ],
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      h('div', { className: 'sw-form-f' },
        h('button', { type: 'button', className: 'sw-btn', onClick: props.onClose }, '取消'),
        h('button', {
          type: 'button',
          className: 'sw-btn danger solid',
          disabled: busy || !canSubmit,
          onClick: () => { void submit() },
        }, busy ? '删除中…' : '确认删除'),
      ),
    ),
  )
}
