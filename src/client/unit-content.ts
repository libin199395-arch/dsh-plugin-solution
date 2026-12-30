/**
 * 节点产物展示、版本记录/对比、产物上传与图片回填弹层（从 src/client/index.ts 拆出）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiPost } from './http.js'
import {
  hasDshmFilePreviewBridge,
  hasDshmReadAloudBridge,
  hasDshmTextShareBridge,
  invokeDshmFilePreview,
  invokeDshmReadAloud,
  invokeDshmTextShare,
  joinClientPath,
  stripMarkdownForSpeech,
} from './dshm-file.js'
import { ArtPreview, contentMediaUrl, isWordNativeVectorPath, localizeInfoList, wordVectorFallbackText, type HighlightSpec } from './mdview.js'
import { ArtifactEditModal } from './artifact-edit.js'
import { XlsxEditorModal } from './xlsx-editor-modal.js'
import { DepositToKnowledgeModal } from './knowledge-project-modals.js'
import { HScrollBar, ImageLightbox, Sheet, UiIcon, sizeText, useMobileNarrow, type Node, type PrimaryAction } from './ui-shared.js'
import { pushRecentVersionNote } from './version-note.js'
import { materialFileKind } from './work-modals.js'
import type { ActiveSearch } from './search-modal.js'
import type { DocFormatRecord } from '../formatlib.js'
import { isImageOutput } from '../doc-metrics.js'
import { splitPendingTips } from '../pendingtips.js'

export { isImageOutput }

/**
 * 计算节点产物与媒体缓存的同步签名：
 * 同一节点下状态、产物路径、版本元信息或正文指纹/字节数变化时，用于主动推进图片 `&v=` 缓存版本。
 */
export function buildUnitMediaSyncKey(
  n: Pick<Node, 'id' | 'status' | 'output' | 'outputVersion'>,
  artSha1?: string,
  artBytes = 0,
): string {
  const ov = n.outputVersion
  return [
    String(n.id ?? ''),
    String(n.status ?? ''),
    String(n.output ?? ''),
    String(ov?.n ?? 0),
    String(ov?.sha1 ?? ''),
    String(ov?.at ?? ''),
    String(ov?.bytes ?? 0),
    String(artSha1 ?? ''),
    String(artBytes),
  ].join('\0')
}

/** Prompt 575：节点详情正文区标题文案（表单节点保持「已填写内容」，其余统一为「节点内容」） */
export function resolveUnitContentHeading(isForm: boolean): string {
  return isForm ? '已填写内容' : '节点内容'
}

/** Task L：清理配套材料模板指令标记（预览态不裸露【页面方向】/【段落|...】等原始语法） */
export function stripDeliverableMarkers(md: string): string {
  return md
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim()
      if (/^【(?:页面方向|分页|分节|页眉|页脚)(?:\|[^】]*)?】$/.test(trimmed)) return ''
      return line
        .replace(/^(\s*)【(?:段落|标题|居中|右对齐|左对齐|空行)(?:\|[^】]*)?】\s*/, '$1')
        .replace(/\{\{ai:\s*([^|}]+)(?:\|[^}]*)?\}\}/g, (_m, title: string) => '（AI段落：' + title.trim() + '）')
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 剪贴板文件的默认名：`剪贴板-1111221530123`（本地时间 MMDDHHmmssSSS，到毫秒，连贴两张不会撞名） */
export function stampName(now = new Date()): string {
  const p2 = (n: number): string => String(n).padStart(2, '0')
  const p3 = (n: number): string => String(n).padStart(3, '0')
  return p2(now.getMonth() + 1)
    + p2(now.getDate())
    + p2(now.getHours())
    + p2(now.getMinutes())
    + p2(now.getSeconds())
    + p3(now.getMilliseconds())
}

/** 一版生成内容（GET /unit/versions 的 versions 元素，v0.21.0） */
export type UnitVersion = { n: number; sha1: string; bytes: number; at: string; attempt: number; outcome: string; note?: string }
export type VersionList = { ok: boolean; current: number; confirmed: number | null; versions: UnitVersion[]; output?: string; isFile?: boolean; error?: string }

/** 版本书时间：本地 `MM-DD HH:mm`（解析不了就原样显示，不编时间） */
export function verTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (x: number): string => String(x).padStart(2, '0')
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

/** Prompt 595：融合头模式下向父组件（UnitPanel）暴露的正文区操作句柄 */
export type UnitContentActionHandle = {
  startEdit: () => void
  openDepositKb: () => void
  readAloud: () => void
  shareText: () => void
  readonly editing: boolean
  readonly artBad: boolean
  readonly canEdit: boolean
  readonly canDepositKb: boolean
  readonly canReadAloud: boolean
  readonly canShareText: boolean
  readonly bodyLength: number | null
}

/** 生成内容 + 版本历史（v0.26.4：从 UnitPanel 搬出，纯搬运 —— 历史弹层的 state 一并搬进组件） */
export type UnitContentProps = {
  n: Node
  primary: PrimaryAction
  isForm: boolean
  art: string | null
  artSha1?: string
  artErr: string
  /** 产物文件尚未落盘（空章节待生成或文件缺失）；为真时放行纯文本节点编辑并显示友好引导文案 */
  artMissing?: boolean
  /** 产物是二进制（xlsx / docx / pdf…）：不显示文本/错误，改显示文件卡 */
  artBinary: boolean
  /** 产物字节数（0 = 还不知道）；文件卡上显示大小 */
  artBytes: number
  /** 表单节点：变量键 → 中文字段的映射（《项目信息清单》表格显示「填写项」用） */
  formLabels: Record<string, string>
  dir: string
  toast: (s: string) => void
  /** 回滚成功后：让父组件重读生成内容并刷新 state */
  onContentChanged: () => void
  /** 可选附加按钮（Prompt 233 起正文区极简净化，UnitPanel 传 null，上传成品收纳至节点配置弹层） */
  artifactBtn?: unknown
  /** 打开全局版本管理（内容版本中心）并自动定位到当前节点 */
  onOpenVersions?: () => void
  /** 全项目搜索联动高亮（仅正文预览态生效） */
  activeSearch?: ActiveSearch | null
  onReopenSearch?: () => void
  onClearSearch?: () => void
  /** 详情栏就地编辑是否有未保存改动（用于切换节点时的丢稿保护） */
  onInlineDirtyChange?: (dirty: boolean) => void
  /**
   * 当前项目生效的全局格式（2026-12-03，方案 A）：节点正文预览按它渲染字体/字号/行距/缩进/
   * 表格边框与表头底纹，与格式管理 A4 预览、合稿全文预览同一口径。缺省 = 原默认阅读样式。
   */
  docFormat?: DocFormatRecord | null
  /** 外部变更序号（工作台助手改图/改稿后自增，驱动媒体缓存刷新） */
  externalMediaRev?: number
  /** 当前节点在合稿中的真实章节编号（如 "3.2.1"，用于图注/表注实时算号） */
  headingNum?: string
  /** 当前节点所在顶层章内在它之前的图数量偏移 */
  figureOffset?: number
  /** 当前节点所在顶层章内在它之前的表数量偏移 */
  tableOffset?: number
  /** 可选：图表编号模式（'seq' 全文顺序编号；其余按章编号） */
  captionNumbering?: 'seq' | 'chapter' | 'field'
  /** Prompt 595：融合头模式下隐藏冗余「节点内容」子标题栏，正文直出（默认 false 保持独立调用向后兼容） */
  hideHeader?: boolean
  /** Prompt 595：向父组件暴露编辑 / 存入知识库 / 朗读 / 分享等动作句柄 */
  actionRef?: { current: UnitContentActionHandle | null }
  /** Prompt 595：正文编辑弹层开关态变更回传（供外层按钮禁用态同步） */
  onEditingChange?: (editing: boolean) => void
  /** 外层全屏覆盖弹层遮挡时挂起后台只读预览 DOM（避免大节点拖垮顶层弹层样式重算） */
  suspended?: boolean
}

export function UnitContent(p: UnitContentProps): unknown {
  const n = p.n
  const isMobile = useMobileNarrow(768)
  // 下面这些别名只为让搬过来的 JSX 一字不改
  const primary = p.primary
  const isForm = p.isForm
  const art = p.art
  const artErr = p.artErr
  const artBinary = p.artBinary
  const artBytes = p.artBytes
  /**
   * AI建议（2026-11-24）：产物里的「【待确认】…」不进合稿正文，单独显示在信息页「AI建议」栏。
   * 这一块显示的是**正文**（`body`）；编辑弹窗仍拿原文 `art`，保存不会把建议弄丢。
   */
  const artSplit = art == null ? null : splitPendingTips(art)
  const body = artSplit == null ? null : artSplit.body
  /**
   * 2026-11-24（老板：清单表格第 1 列显示中文填写项）：表单节点的预览把变量键换成字段中文名；
   * 「原文」模式仍给原始 Markdown（用户要看真文件时不能骗他）。产物文件本身不改。
   */
  const rawDisplayBody = isForm && body != null ? localizeInfoList(body, p.formLabels) : body
  const displayBody = n.deliverable === true && rawDisplayBody != null
    ? stripDeliverableMarkers(rawDisplayBody)
    : rawDisplayBody
  /**
   * 2026-11-24（老板：生成文件时这里不能这样显示）：
   * 非 md/txt 的产物按「文件」对待 —— 正文区顶部先给一行文件卡（图标 + 文件名 + 类型/大小 + 打开文件），
   * 二进制产物不再显示「不是文本文件（含 NUL 字节）」这种内部原因；图片仍照旧在卡片下面渲染。
   */
  const outIsPlainText = /\.(md|markdown|txt)$/i.test(n.output)
  const artMissing = p.artMissing === true || /^产物不存在[：:]/.test(artErr)
  /** 读取出错（或超长被截断）：编辑按钮要禁用，别让人拿着截断稿去保存；待生成空章节允许直接进入节点编辑 */
  const artBad = artErr !== '' && !(outIsPlainText && artMissing && !artBinary)
  const canReadAloud = hasDshmReadAloudBridge()
  const canShareText = hasDshmTextShareBridge()
  const outName = n.output === '' ? '' : (n.output.split(/[\\/]/).pop() ?? '')
  const outKind = materialFileKind(outName)
  const outExt = (/\.([a-z0-9]+)$/i.exec(n.output)?.[1] ?? '').toLowerCase()
  /** 只在"确实读到了这个文件"时画卡（bytes 只有读成功 / 二进制才给），产物不存在时不画一张空卡 */
  const showFileCard = n.output !== '' && !outIsPlainText && (artBytes > 0 || artBinary)
  /**
   * 图片产物把图放「生成内容」最上面（2026-11-24 老板）；同样要求文件确实存在 ——
   * 产物丢了（bytes=0 且有 error）就落到下面的错误提示，不挂一张破图。
   */
  const showArtImage = n.output !== '' && isImageOutput(n.output) && (artBytes > 0 || artBinary)
  /** 用系统默认程序打开产物（原来只挂在标题行，现在文件卡右侧也用同一个动作） */
  const openOutputFile = (): void => {
    if (n.output === '') return
    const targetPath = joinClientPath(p.dir, n.output)
    void (async () => {
      try {
        const j = await apiPost<{ ok?: boolean; via?: string; path?: string; error?: string }>(API + '/unit/open-file', {
          dialog: p.dir,
          path: targetPath,
          clientBridge: hasDshmFilePreviewBridge(),
        })
        if (j.ok !== true) { p.toast(String(j.error ?? '打开失败')); return }
        if (j.via === 'dshm-bridge') {
          const r = invokeDshmFilePreview(typeof j.path === 'string' && j.path !== '' ? j.path : targetPath)
          if (!r.ok) { p.toast(r.error); return }
          p.toast('正在打开系统预览' + (outName !== '' ? '：' + outName : ''))
        }
      } catch (e) { p.toast('打开失败：' + (e instanceof Error ? e.message : String(e))) }
    })()
  }
  /** 通过安全下载接口将产物保存到本地（平板/手机/非 Windows 设备可直接用本机应用查看） */
  const downloadOutputFile = (): void => {
    if (n.output === '') return
    const url = API + '/unit/download-file?dialog=' + encodeURIComponent(p.dir) + '&rel=' + encodeURIComponent(n.output.replace(/\\/g, '/'))
    const a = document.createElement('a')
    a.href = url
    a.download = outName
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  /** v0.30.0：生成内容编辑弹层开关（始终保持所见即所得渲染视图，不再提供源码切换） */
  const [editing, setEditing] = useState(false)
  /** 全项目搜索联动：正文内命中总数、当前焦点命中序号、预览容器 ref */
  const viewRef = useRef<HTMLDivElement | null>(null)
  const [curHitIdx, setCurHitIdx] = useState(0)
  const [hitTotal, setHitTotal] = useState(0)
  const activeSearch = p.activeSearch != null && p.activeSearch.query !== '' ? p.activeSearch : null
  const hlSpec: HighlightSpec | null = activeSearch != null && !editing
    ? { query: activeSearch.query, caseSensitive: activeSearch.caseSensitive, activeIndex: curHitIdx }
    : null

  // 搜索目标变化（或重新点选另一条片段）时同步焦点序号
  useEffect(() => {
    if (activeSearch == null) {
      setCurHitIdx(0)
      setHitTotal(0)
      return
    }
    setCurHitIdx(Math.max(0, activeSearch.targetOccurrence))
  }, [activeSearch?.query, activeSearch?.caseSensitive, activeSearch?.targetOccurrence, activeSearch?.seq, n.id])

  // 正文加载/渲染完成后统计真实高亮数，并将当前焦点项平滑滚动到可视区居中
  useEffect(() => {
    if (hlSpec == null || body == null || body.trim() === '') {
      setHitTotal(0)
      return
    }
    const el = viewRef.current
    if (el == null) return
    const marks = el.querySelectorAll('mark.sw-hit')
    const total = marks.length
    setHitTotal(total)
    if (total === 0) return
    if (curHitIdx >= total) {
      setCurHitIdx(0)
      return
    }
    const cur = el.querySelector('mark.sw-hit.cur') as HTMLElement | null
    if (cur != null && typeof cur.scrollIntoView === 'function') {
      cur.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [hlSpec?.query, hlSpec?.caseSensitive, curHitIdx, body, displayBody, activeSearch?.seq])
  /** v0.35.4：生成内容里的图片点开看原图（空串 = 不显示） */
  const [artZoom, setArtZoom] = useState('')
  /** `mediaRev` 是"换过图"的计数 —— 给 `/content/media` 加 `&v=`，避免浏览器缓存老图 */
  const [mediaRev, setMediaRev] = useState(() => Date.now())
  const prevExternalMediaRevRef = useRef(p.externalMediaRev ?? 0)
  useEffect(() => {
    const nextRev = p.externalMediaRev ?? 0
    if (nextRev === prevExternalMediaRevRef.current) return
    prevExternalMediaRevRef.current = nextRev
    setMediaRev((r) => Math.max(r + 1, Date.now()))
  }, [p.externalMediaRev])
  const unitMediaSyncKey = buildUnitMediaSyncKey(n, p.artSha1, p.artBytes)
  const prevUnitMediaRef = useRef<{ id: string; key: string }>({ id: n.id, key: unitMediaSyncKey })
  useEffect(() => {
    const prev = prevUnitMediaRef.current
    if (prev.id !== n.id) {
      prevUnitMediaRef.current = { id: n.id, key: unitMediaSyncKey }
      return
    }
    if (prev.key === unitMediaSyncKey) return
    prevUnitMediaRef.current = { id: n.id, key: unitMediaSyncKey }
    setMediaRev((r) => Math.max(r + 1, Date.now()))
  }, [n.id, unitMediaSyncKey])
  /** Prompt 266：.xlsx 产物 0 Token 在线表格编辑弹窗开关 */
  const [xlsxEditing, setXlsxEditing] = useState(false)
  const [depositKbOpen, setDepositKbOpen] = useState(false)
  useEffect(() => { setXlsxEditing(false); setDepositKbOpen(false) }, [n.id])

  const updateEditing = (next: boolean): void => {
    setEditing(next)
    p.onEditingChange?.(next)
  }

  const canEdit = !isForm && n.output !== ''
  const canDepositKb = !isForm && outIsPlainText && body != null && body.trim() !== ''
  const canReadAloudAction = canDepositKb && canReadAloud
  const canShareTextAction = canDepositKb && canShareText

  const startEdit = (): void => {
    if (!canEdit || artBad) return
    updateEditing(true)
  }
  const openDepositKb = (): void => {
    if (!canDepositKb) return
    setDepositKbOpen(true)
  }
  const readAloud = (): void => {
    if (!canReadAloudAction || body == null) return
    const r = invokeDshmReadAloud(stripMarkdownForSpeech(body))
    p.toast(r.ok ? '已开始系统朗读' : r.error)
  }
  const shareText = (): void => {
    if (!canShareTextAction || body == null) return
    const cleaned = stripMarkdownForSpeech(body)
    const title = (n.title ?? '').trim()
    const payload = title !== '' && cleaned !== '' ? `${title}\n\n${cleaned}` : (cleaned || title)
    const r = invokeDshmTextShare(payload)
    p.toast(r.ok ? '已调起系统分享' : r.error)
  }

  if (p.actionRef != null) {
    p.actionRef.current = {
      startEdit,
      openDepositKb,
      readAloud,
      shareText,
      editing,
      artBad,
      canEdit,
      canDepositKb,
      canReadAloud: canReadAloudAction,
      canShareText: canShareTextAction,
      bodyLength: body == null ? null : body.length,
    }
  }
  useEffect(() => () => {
    if (p.actionRef != null) p.actionRef.current = null
  }, [p.actionRef])
  /**
   * 图片产物统一渲染。**不看能不能读出文本**：PNG 是二进制（读文本会撞 NUL 被拒），
   * 但图本身还在磁盘上，走 /content/media 就能显示；SVG 则可读文本、也能当图渲染。
   * 2026-11-24 起文件卡 + 这张图并存（卡片给名称/类型/打开方式，下面看图）。
   */
  const artImgSrc = contentMediaUrl(p.dir, n.output, mediaRev)
  const artFigure = h('figure', { className: 'sw-md-fig' },
    h('img', {
      key: 'art-img:' + artImgSrc,
      className: 'sw-md-img', src: artImgSrc, alt: n.title, loading: 'lazy',
      title: '点一下看原图',
      style: { cursor: 'zoom-in' },
      onLoad: (e: { currentTarget?: HTMLImageElement | null }) => {
        const img = e?.currentTarget
        if (img == null) return
        if (img.style != null) img.style.display = ''
        const box = typeof img.closest === 'function' ? (img.closest('figure') ?? img.parentElement) : img.parentElement
        if (box != null) {
          if (typeof box.querySelectorAll === 'function') {
            for (const stale of Array.from(box.querySelectorAll('.sw-md-img-vector'))) stale.remove()
          } else if (typeof box.querySelector === 'function') {
            box.querySelector('.sw-md-img-vector')?.remove()
          }
        }
      },
      onError: isWordNativeVectorPath(n.output)
        ? (e: { currentTarget: HTMLImageElement }) => {
          const img = e.currentTarget
          img.style.display = 'none'
          const box = img.closest('figure') ?? img.parentElement
          if (box == null || box.querySelector('.sw-md-img-vector') != null) return
          const tip = document.createElement('div')
          tip.className = 'sw-md-img-vector'
          tip.textContent = wordVectorFallbackText(n.output)
          box.insertBefore(tip, img.nextSibling)
        }
        : undefined,
      onClick: () => setArtZoom(artImgSrc),
    }),
    h('figcaption', { className: 'sw-md-cap' }, n.title))

  return (
    // Prompt 118 / Prompt 575 / Prompt 595：融合头模式隐藏冗余「节点内容」子标题栏，正文直出；独立调用保持向后兼容
    h('div', { className: 'sw-block sw-block-art' + (p.hideHeader === true ? ' sw-block-art-headless' : '') },
      p.hideHeader === true
        ? null
        : h('div', { className: 'sw-block-h' },
          h('div', { className: 'sw-hdr-titlewrap sw-art-titlewrap' },
            h('span', { className: 'sw-art-title' }, resolveUnitContentHeading(isForm)),
            h('div', { className: 'sw-hdr-submeta sw-art-submeta' },
              body == null ? null : h('span', { className: 'sw-art-cnt' }, String(body.length) + ' 字'),
              body == null ? null : h('span', { className: 'sw-art-dot', 'aria-hidden': 'true' }, '·'),
              h('span', {
                className: 'sw-vbd',
                title: n.outputVersion == null
                  ? '还没有版本：第一次生成成功 / 面板保存 / 打开「版本记录」时，会把现有节点内容补登为 v1'
                  : '当前节点内容是 v' + String(n.outputVersion.n) + '（' + verTime(n.outputVersion.at) + ' · ' + String(n.outputVersion.bytes) + ' 字节）\n每次成功生成、面板保存、回滚都会新建一版',
              }, 'v' + String(n.outputVersion?.n ?? 0)),
              n.outputVersion != null && n.outputVersion.at !== ''
                ? h('span', { className: 'sw-art-dot', 'aria-hidden': 'true' }, '·')
                : null,
              n.outputVersion != null && n.outputVersion.at !== ''
                ? h('span', {
                  className: 'sw-art-at',
                  title: '更新时间：' + new Date(n.outputVersion.at).toLocaleString('zh-CN')
                    + ' · 来源：' + (n.outputVersion.attempt === 0 ? '人工编辑 / 回滚' : 'AI 生成（第 ' + String(n.outputVersion.attempt) + ' 次）'),
                }, verTime(n.outputVersion.at))
                : null,
            ),
          ),
          h(HScrollBar, { className: 'sw-art-acts-scroll', innerClassName: 'sw-art-acts', size: 'sub', fadeBg: 'var(--sw-pane-main, #ffffff)' },
            canEdit
              ? h('button', {
                className: 'sw-art-btn',
                disabled: editing || artBad,
                title: artBad
                  ? '节点内容读取异常（或超长被截断），先处理读取问题再编辑'
                  : '编辑节点内容（所见即所得渲染编辑）；保存会新建一个版本（manual）并取消确认',
                onClick: startEdit,
              },
                h(UiIcon, { name: 'edit' }),
                editing ? '编辑中…' : '编辑',
              )
              : null,
            h('button', {
              className: 'sw-art-btn',
              disabled: n.output === '' || p.onOpenVersions == null,
              title: n.output === ''
                ? '这个节点没有节点内容路径，没有可看的版本历史'
                : '打开版本管理（内容版本中心），自动定位到本节点进行查看、任意两版对比、编辑或回滚',
              onClick: () => p.onOpenVersions?.(),
            },
              h(UiIcon, { name: 'history' }),
              isMobile ? '版本' : '版本管理',
            ),
            canDepositKb
              ? h('button', {
                type: 'button',
                className: 'sw-art-btn',
                title: '将本节已撰写的现状、架构或规范正文一键沉淀至跨项目全局知识库（自动归档配图并剔除待确认标记）',
                onClick: openDepositKb,
              },
                h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                  h('path', { d: 'M3.5 2.5h9v11h-9zM6 5.5h4M8 4.2v4.6M5.8 7l2.2 2.2L10.2 7M5.5 11.2h5' }),
                ),
                isMobile ? '存知识' : '存入知识库',
              )
              : null,
            canReadAloudAction
              ? h('button', {
                type: 'button',
                className: 'sw-art-btn',
                title: '使用系统语音朗读本节正文',
                onClick: readAloud,
              },
                h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                  h('path', { d: 'M2.5 6h2.6l3.2-2.6v9.2L5.1 10H2.5z' }),
                  h('path', { d: 'M10.8 5.6a3.4 3.4 0 0 1 0 4.8M12.6 3.8a6 6 0 0 1 0 8.4' }),
                ),
                '朗读',
              )
              : null,
            canShareTextAction
              ? h('button', {
                type: 'button',
                className: 'sw-art-btn',
                title: '通过系统分享发送本节纯文本正文',
                onClick: shareText,
              },
                h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                  h('circle', { cx: 12, cy: 3.5, r: 1.8 }),
                  h('circle', { cx: 4, cy: 8, r: 1.8 }),
                  h('circle', { cx: 12, cy: 12.5, r: 1.8 }),
                  h('path', { d: 'M5.6 7.1l4.8-2.7M5.6 8.9l4.8 2.7' }),
                ),
                '分享',
              )
              : null,
            p.artifactBtn ?? null,
          ),
        ),
      h('div', { className: 'sw-block-b sw-art' },
        activeSearch != null && !editing
          ? h('div', { className: 'sw-hit-bar', role: 'status' },
            h('span', null, '当前搜索：'),
            h('span', { className: 'sw-hit-bar-q', title: activeSearch.query }, '“' + activeSearch.query + '”'),
            h('span', { className: 'sw-hit-bar-pos' },
              hitTotal > 0
                ? ' · 第 ' + String(Math.min(curHitIdx + 1, hitTotal)) + '/' + String(hitTotal) + ' 处'
                : ' · 第 0/0 处',
            ),
            h('span', { className: 'sw-grow' }),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: hitTotal <= 1,
              title: '跳到本节上一处命中',
              onClick: () => { if (hitTotal > 0) setCurHitIdx((i) => (i - 1 + hitTotal) % hitTotal) },
            }, '↑ 上一处'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: hitTotal <= 1,
              title: '跳到本节下一处命中',
              onClick: () => { if (hitTotal > 0) setCurHitIdx((i) => (i + 1) % hitTotal) },
            }, '↓ 下一处'),
            p.onReopenSearch != null
              ? h('button', {
                type: 'button',
                className: 'sw-mini',
                title: '重新展开刚才保留结果的搜索弹窗',
                onClick: () => p.onReopenSearch?.(),
              }, '回搜索结果')
              : null,
            p.onClearSearch != null
              ? h('button', {
                type: 'button',
                className: 'sw-mini',
                title: '清除当前搜索高亮',
                onClick: () => p.onClearSearch?.(),
              }, '× 清除')
              : null,
          )
          : null,
        // 2026-11-24（老板：图片也加上去，放在生成内容最上方）：图片产物把图放最上面，
        // 文件条（名称/类型/大小/打开文件）退到图下面；其它文件条仍在最上面。
        showArtImage
          ? h('div', { className: 'sw-art-view', 'data-sw-mq-ignore': '1' }, artFigure)
          : null,
        // 非 Markdown 纯二进制文件产物（如 .xlsx / .docx）保留通用文件卡；图片不再挂打开文件/编辑 SVG/回填按钮
        showFileCard && !isImageOutput(n.output)
          ? h('div', { className: 'sw-artfile' },
            h('span', { className: 'sw-artfile-ico', 'aria-hidden': 'true' }, outKind.ico),
            h('span', { className: 'sw-artfile-name', title: n.output }, outName),
            h('span', { className: 'sw-artfile-meta' },
              outKind.label + (outExt === '' ? '' : ' · .' + outExt) + (artBytes > 0 ? ' · ' + sizeText(artBytes) : '')),
            h('span', { className: 'sw-grow' }),
            outExt === 'xlsx'
              ? h('button', {
                type: 'button',
                className: 'sw-btn pri',
                title: '编辑 Excel 表格（保留原样式、公式与合并单元格）',
                onClick: () => setXlsxEditing(true),
              }, '编辑表格')
              : null,
            h('button', {
              className: 'sw-btn pri',
              title: '用系统默认程序打开产物：' + n.output,
              onClick: openOutputFile,
            }, '打开文件'),
            h('button', {
              type: 'button',
              className: 'sw-btn',
              title: '下载到本地：' + n.output,
              onClick: downloadOutputFile,
            }, '下载'),
          )
          : null,
        // 图已经在上面画过了；二进制非图只有文件卡；其余走正文/提示
        showArtImage
          ? null
          : artBinary
            ? null
            : artErr !== ''
              // v0.39.1：表单节点的产物（项目信息清单）与待生成空章节本来就要提交/生成后才存在 ——
              // 别把含本机绝对路径的「产物不存在：…」内部错误直接展示给用户
              ? h('span', { className: 'sw-dim' }, isForm
                ? '还没有提交：点上方「' + primary.label + '」填完并提交后，这里会出现《项目信息清单》（' + n.output + '）。'
                : artMissing
                  ? (n.status === 'planned' || n.status === 'blocked' || n.status === 'canceled'
                    ? (primary.kind === 'gen'
                      ? '这一节尚未生成。可点上方「' + primary.label + '」或右上角「开工」自动生成，也可点「节点编辑」直接编写，或在下方「附件管理」添加参考文件。'
                      : '这一节尚未生成内容，可点上方「节点编辑」直接编写，或在下方「附件管理」添加参考文件。')
                    : '未找到本节产物文件（' + n.output + '），可点「节点编辑」重新编写或点「重新生成」恢复。')
                  : artErr)
              : body == null
                ? h('span', { className: 'sw-dim' }, '读取中…')
                : body.trim() === ''
                  ? h('span', { className: 'sw-dim' }, artSplit != null && artSplit.tips.length > 0
                    // 只剩 AI建议、正文被清空：别说成"没有生成内容"，让人知道内容去哪了
                    ? '这一节正文为空：' + String(artSplit.tips.length) + ' 条【待确认】已单独列在上方「AI建议」里，不会进合稿。'
                    : primary.kind === 'fill'
                      ? '这一节没有正文节点内容：关键信息在上方「' + primary.label + '」里填写。'
                      : '这一节还没有节点内容。点上方「' + primary.label + '」派工，或在下方「附件管理」添加附件后再生成。')
                  : h('div', null,
                    editing || p.suspended === true
                      ? h('div', {
                        className: 'sw-art-view sw-art-view-suspended',
                        'data-sw-mq-ignore': '1',
                        ref: viewRef,
                      })
                      : h('div', {
                        className: 'sw-art-view',
                        'data-sw-mq-ignore': '1',
                        ref: viewRef,
                      },
                        h(ArtPreview, {
                          text: displayBody ?? '',
                          dir: p.dir,
                          docFormat: p.docFormat ?? null,
                          onPreview: setArtZoom,
                          rev: mediaRev,
                          highlight: hlSpec,
                          density: 'sidebar',
                          chapterNum: p.headingNum,
                          figureOffset: p.figureOffset,
                          tableOffset: p.tableOffset,
                          captionNumbering: p.captionNumbering,
                        })),
                  )),
      // v0.35.4：图片点开看原图（与补充内容的缩略图预览共用同一个遮罩）
      h(ImageLightbox, { src: artZoom, onClose: () => setArtZoom('') }),
      // 统一正文编辑弹窗（与合稿全文预览共用 ArtifactEditModal；图片替换与双击编辑 SVG 均在编辑态内完成）
      editing ? h(ArtifactEditModal, {
        key: 'art-edit-' + n.id,
        dir: p.dir,
        nodeId: n.id,
        title: '编辑节点内容',
        sub: n.title + (n.outputVersion != null ? ' · v' + String(n.outputVersion.n) : ''),
        headingNum: p.headingNum,
        chapterNum: p.headingNum,
        nodeTitle: n.title,
        figureOffset: p.figureOffset,
        tableOffset: p.tableOffset,
        captionNumbering: p.captionNumbering,
        onNodeTitleSaved: () => p.onContentChanged(),
        initialText: art ?? '',
        initialSha1: artMissing ? '' : (p.artSha1 ?? n.outputVersion?.sha1),
        defaultView: 'edit',
        initialQuery: activeSearch?.query ?? '',
        initialCaseSensitive: activeSearch?.caseSensitive ?? false,
        initialOccurrence: activeSearch != null ? (curHitIdx >= 0 ? curHitIdx : activeSearch.targetOccurrence) : 0,
        mediaRev,
        onMediaRevChange: () => {
          setMediaRev((x) => x + 1)
          p.onContentChanged()
        },
        onPreviewImage: setArtZoom,
        toast: p.toast,
        onSaved: () => {
          updateEditing(false)
          p.onContentChanged()
        },
        onClose: () => updateEditing(false),
      }) : null,
      // Prompt 266：.xlsx 产物 0 Token 在线多 Sheet 表格编辑弹窗
      depositKbOpen ? h(DepositToKnowledgeModal, {
        key: 'deposit-kb-' + n.id,
        dir: p.dir,
        unitId: n.id,
        unitTitle: n.title,
        toast: p.toast,
        onClose: () => setDepositKbOpen(false),
      }) : null,
      xlsxEditing && outExt === 'xlsx' ? h(XlsxEditorModal, {
        key: 'xlsx-edit-' + n.id,
        dir: p.dir,
        nodeId: n.id,
        title: n.title,
        sub: n.title + (n.outputVersion != null ? ' · v' + String(n.outputVersion.n) : ''),
        outputRel: n.output,
        toast: p.toast,
        onSaved: () => {
          p.onContentChanged()
        },
        onClose: () => setXlsxEditing(false),
      }) : null,
    )
  )
}

/**
 * 「直接上传节点产物」入口按钮（2026-11-24；Prompt 233 收纳至节点配置弹层）。
 * 只负责开弹层；选文件 / 校验 / 提交都在 `ArtifactUploadSheet` 里。
 * 传 `output` 是为了在弹层里写清"会存成哪个文件名"，并在没有产物路径时直接禁用按钮。
 */
export function ArtifactUpload(props: {
  dir: string; id: string; output: string; title: string
  toast: (s: string) => void; onDone?: () => void
  label?: string; className?: string; overSheet?: boolean
}): unknown {
  const [open, setOpen] = useState(false)
  const label = props.label ?? '上传产物'
  return h('div', { style: { display: 'contents' } },
    h('button', {
      type: 'button',
      className: props.className ?? 'sw-art-btn',
      disabled: props.output === '',
      'aria-label': label,
      title: props.output === ''
        ? '这一节还没有产物路径，不能直接上传'
        : '直接将本地文件写入本节产物，旧版自动保留在版本管理中，不消耗 AI 费用',
      onClick: () => setOpen(true),
    },
      h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M8 10.5V3M5.2 5.8L8 3l2.8 2.8M3 12.5h10',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      ),
      label,
    ),
    open
      ? h(ArtifactUploadSheet, {
        dir: props.dir, id: props.id, output: props.output, title: props.title,
        overSheet: props.overSheet,
        toast: props.toast, onDone: props.onDone, onClose: () => setOpen(false),
      })
      : null,
  )
}

/** 单次直接上传节点产物的最大允许体积（200 MiB，与服务端 /unit/upload-artifact 保持一致） */
export const ARTIFACT_UPLOAD_MAX_BYTES = 200 * 1024 * 1024

export type ArtifactUploadStatus = 'idle' | 'ready' | 'empty' | 'too_large' | 'ext_mismatch'

export type ArtifactUploadSelection = {
  targetPath: string
  targetDir: string
  targetName: string
  targetExt: string
  fileName: string
  fileSize: number
  fileExt: string
  status: ArtifactUploadStatus
  canUpload: boolean
  willAutoRename: boolean
  error: string
}

function extractExtNoDot(filePath: string): string {
  const norm = String(filePath ?? '').replace(/\\/g, '/')
  const slash = norm.lastIndexOf('/')
  const base = slash >= 0 ? norm.slice(slash + 1) : norm
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

/**
 * 解析「直接上传节点产物」的选中文件校验与自动重命名状态（纯函数，零 DOM/React 依赖）：
 * - 空文件（0 B）、超 200 MiB、扩展名不匹配均前置拦截；
 * - 扩展名大小写归一（如 .XLSX 与 .xlsx 视为同格式）；
 * - 异名同格式为正常合法态（willAutoRename: true），上传时自动按目标产物路径保存。
 */
export function resolveArtifactUploadSelection(
  outputPath: string,
  file: { name: string; size: number } | null,
): ArtifactUploadSelection {
  const targetPath = typeof outputPath === 'string' ? outputPath.trim() : ''
  const normTarget = targetPath.replace(/\\/g, '/')
  const slash = normTarget.lastIndexOf('/')
  const targetDir = slash >= 0 ? normTarget.slice(0, slash + 1) : ''
  const targetName = slash >= 0 ? normTarget.slice(slash + 1) : normTarget
  const targetExt = extractExtNoDot(targetName)

  if (file == null) {
    return {
      targetPath,
      targetDir,
      targetName,
      targetExt,
      fileName: '',
      fileSize: 0,
      fileExt: '',
      status: 'idle',
      canUpload: false,
      willAutoRename: false,
      error: '',
    }
  }

  const fileName = String(file.name ?? '')
  const fileSize = Number.isFinite(file.size) ? file.size : 0
  const fileExt = extractExtNoDot(fileName)

  if (fileSize <= 0) {
    return {
      targetPath,
      targetDir,
      targetName,
      targetExt,
      fileName,
      fileSize,
      fileExt,
      status: 'empty',
      canUpload: false,
      willAutoRename: false,
      error: '文件为空（0 B），无法上传',
    }
  }

  if (fileSize > ARTIFACT_UPLOAD_MAX_BYTES) {
    return {
      targetPath,
      targetDir,
      targetName,
      targetExt,
      fileName,
      fileSize,
      fileExt,
      status: 'too_large',
      canUpload: false,
      willAutoRename: false,
      error: '文件超过 200 MB 上限，请精简后再上传',
    }
  }

  if (targetExt !== '' && fileExt !== targetExt) {
    const actualDesc = fileExt !== '' ? '.' + fileExt : '无扩展名'
    return {
      targetPath,
      targetDir,
      targetName,
      targetExt,
      fileName,
      fileSize,
      fileExt,
      status: 'ext_mismatch',
      canUpload: false,
      willAutoRename: false,
      error: '文件格式不匹配：本节产物需要 .' + targetExt + ' 文件，当前为 ' + actualDesc + '，请重新选择或拖入对应格式文件',
    }
  }

  return {
    targetPath,
    targetDir,
    targetName,
    targetExt,
    fileName,
    fileSize,
    fileExt,
    status: 'ready',
    canUpload: true,
    willAutoRename: targetName !== '' && fileName !== targetName,
    error: '',
  }
}

/**
 * 直接上传节点产物弹层：
 *  - 支持点击选择与整区拖拽导入（嵌套 dragDepth 防闪烁、拖入替换、多文件取首个并提示）；
 *  - 无需手动本地改名，只要扩展名与本节产物一致即可自动重命名落盘；
 *  - 覆盖现有产物前服务端会自动将旧版归档至「版本管理」。
 */
export function ArtifactUploadSheet(props: {
  dir: string; id: string; output: string; title: string
  overSheet?: boolean
  toast: (s: string) => void; onDone?: () => void; onClose: () => void
}): unknown {
  const [file, setFile] = useState<File | null>(null)
  const [data, setData] = useState('')
  const [reading, setReading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [multiNotice, setMultiNotice] = useState('')
  const [note, setNote] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const dragDepthRef = useRef(0)
  const readSeqRef = useRef(0)

  useEffect(() => () => {
    readSeqRef.current += 1
  }, [])

  const selection = resolveArtifactUploadSelection(props.output, file)
  const noteInputId = 'sw-artup-note-' + props.id

  const acceptPickedFiles = (fileList: ArrayLike<File> | null | undefined): void => {
    if (busy || fileList == null || fileList.length === 0) return
    const picked = fileList[0]
    if (picked == null) return
    setMultiNotice(fileList.length > 1 ? '本节仅支持 1 份产物，已选用首个文件：' + picked.name : '')
    setErr('')
    setFile(picked)
    const nextSel = resolveArtifactUploadSelection(props.output, picked)
    readSeqRef.current += 1
    const seq = readSeqRef.current
    if (!nextSel.canUpload) {
      setData('')
      setReading(false)
      return
    }
    setData('')
    setReading(true)
    try {
      const reader = new FileReader()
      reader.onload = () => {
        if (readSeqRef.current !== seq) return
        setData(String(reader.result ?? ''))
        setReading(false)
      }
      reader.onerror = () => {
        if (readSeqRef.current !== seq) return
        setData('')
        setErr('读取文件失败，请重试或重新选择文件')
        setReading(false)
      }
      reader.readAsDataURL(picked)
    } catch (e) {
      if (readSeqRef.current !== seq) return
      setData('')
      setErr('读取文件失败：' + (e instanceof Error ? e.message : String(e)))
      setReading(false)
    }
  }

  const openFilePicker = (): void => {
    if (busy) return
    fileInputRef.current?.click()
  }

  const clearFile = (): void => {
    if (busy) return
    readSeqRef.current += 1
    setFile(null)
    setData('')
    setReading(false)
    setErr('')
    setMultiNotice('')
  }

  type DragEventLike = {
    preventDefault(): void
    stopPropagation?: () => void
    dataTransfer?: {
      dropEffect?: string
      types?: ArrayLike<string> | null
      files?: ArrayLike<File> | null
    } | null
  }

  const isFileDrag = (dt: DragEventLike['dataTransfer']): boolean => {
    if (dt == null) return true
    if (dt.files != null && dt.files.length > 0) return true
    if (dt.types == null || dt.types.length === 0) return true
    for (let i = 0; i < dt.types.length; i += 1) {
      if (dt.types[i] === 'Files') return true
    }
    return false
  }

  const handleDragEnter = (e: DragEventLike): void => {
    if (!isFileDrag(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation?.()
    if (busy) return
    dragDepthRef.current += 1
    setDragOver(true)
  }

  const handleDragOver = (e: DragEventLike): void => {
    if (!isFileDrag(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation?.()
    if (busy) return
    if (e.dataTransfer != null) {
      try { e.dataTransfer.dropEffect = 'copy' } catch { /* 只读 dataTransfer 忽略 */ }
    }
    setDragOver(true)
  }

  const handleDragLeave = (e: DragEventLike): void => {
    if (!isFileDrag(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation?.()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragOver(false)
  }

  const handleDrop = (e: DragEventLike): void => {
    if (!isFileDrag(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation?.()
    dragDepthRef.current = 0
    setDragOver(false)
    if (busy) return
    acceptPickedFiles(e.dataTransfer?.files)
  }

  const canSubmit = !busy && !reading && file != null && selection.canUpload && data !== '' && selection.targetPath !== ''
  const submitTitle = selection.targetPath === ''
    ? '当前节点未配置产物路径'
    : (file == null
      ? '请先选择或拖入文件'
      : (!selection.canUpload
        ? selection.error
        : (reading
          ? '正在读取文件…'
          : (selection.willAutoRename
            ? '上传并自动保存为「' + selection.targetName + '」'
            : '上传并覆盖本节产物'))))

  const submit = async (): Promise<void> => {
    if (!canSubmit || file == null) return
    setBusy(true); setErr('')
    try {
      const trimmedNote = note.trim()
      if (trimmedNote !== '') pushRecentVersionNote(trimmedNote)
      const j = await apiPost<{
        ok?: boolean; error?: string; bytes?: number; n?: number; savedRel?: string; savedName?: string
      }>(API + '/unit/upload-artifact', {
        dialog: props.dir,
        id: props.id,
        name: file.name,
        data,
        ...(trimmedNote !== '' ? { note: trimmedNote } : {}),
      })
      if (j.ok !== true) {
        const msg = String(j.error ?? '上传失败')
        setErr(msg.includes('未知路径')
          ? '服务端还是旧版本：重启 DSH 后这个上传才生效（面板已经更新）'
          : msg)
        return
      }
      const vn = typeof j.n === 'number' && Number.isInteger(j.n) && j.n > 0 ? j.n : 0
      const bytesText = sizeText(Number(j.bytes ?? file.size ?? 0))
      const savedName = typeof j.savedName === 'string' && j.savedName.trim() !== ''
        ? j.savedName.trim()
        : selection.targetName
      if (selection.willAutoRename && savedName !== '') {
        props.toast(vn > 0
          ? '已自动保存为「' + savedName + '」（v' + String(vn) + ' · ' + bytesText + '）'
          : '已自动保存为「' + savedName + '」（' + bytesText + '）')
      } else {
        props.toast(vn > 0
          ? '产物上传完成：v' + String(vn) + '（' + bytesText + '）'
          : '产物上传完成：' + bytesText)
      }
      await Promise.resolve(props.onDone?.())
      props.onClose()
    } catch (e) {
      setErr('上传失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  const pickedKind = file != null ? materialFileKind(file.name) : null
  const dropClassName = 'sw-artup-drop'
    + (dragOver ? ' is-over' : '')
    + (file != null ? ' has-file' : '')
    + (file != null && !selection.canUpload ? ' is-error' : '')

  return h(Sheet, {
    key: 'art-up',
    title: '直接上传节点产物',
    sub: props.title,
    className: 'sw-artup-sheet',
    wrapClassName: props.overSheet === true ? 'sw-asm-over' : undefined,
    onClose: props.onClose,
    footer: h('div', { className: 'sw-sheet-f sw-artup-foot' },
      h('span', { className: 'sw-hint sw-artup-foot-hint' }, '覆盖当前产物，旧版自动保留在「版本管理」中'),
      h('span', { className: 'sw-grow' }),
      h('button', { type: 'button', className: 'sw-btn', disabled: busy, onClick: props.onClose }, '取消'),
      h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: !canSubmit,
        title: submitTitle,
        onClick: () => { void submit() },
      },
        busy ? h('span', { className: 'sw-spin', 'aria-hidden': 'true' }) : h(UiIcon, { name: 'upload', size: 14 }),
        busy ? '上传中…' : '上传到该节点',
      ),
    ),
  },
    h('div', {
      className: 'sw-artup' + (dragOver ? ' is-drag-active' : ''),
      onDragEnter: handleDragEnter,
      onDragOver: handleDragOver,
      onDragLeave: handleDragLeave,
      onDrop: handleDrop,
    },
      h('input', {
        ref: fileInputRef,
        type: 'file',
        accept: selection.targetExt !== '' ? '.' + selection.targetExt : undefined,
        style: { display: 'none' },
        disabled: busy,
        onChange: (e: { target?: { files?: ArrayLike<File> | null; value?: string } }) => {
          const files = e.target?.files ?? null
          if (e.target != null) e.target.value = ''
          acceptPickedFiles(files)
        },
      }),
      // ① 顶部目标摘要卡
      h('div', { className: 'sw-artup-target' },
        h('div', { className: 'sw-artup-target-h' },
          h('span', { className: 'sw-artup-target-t' }, '目标保存位置'),
          h('div', { className: 'sw-artup-badges' },
            selection.targetExt !== ''
              ? h('span', { className: 'sw-artup-badge is-ext' }, '.' + selection.targetExt)
              : null,
            h('span', { className: 'sw-artup-badge is-auto' }, '自动改名'),
          ),
        ),
        h('div', { className: 'sw-artup-path' },
          selection.targetPath === ''
            ? h('span', { className: 'sw-artup-path-dir' }, '（未配置产物路径）')
            : [
              selection.targetDir !== ''
                ? h('span', { key: 'dir', className: 'sw-artup-path-dir' }, selection.targetDir)
                : null,
              h('span', { key: 'name', className: 'sw-artup-path-name' }, selection.targetName),
            ],
        ),
        h('div', { className: 'sw-artup-target-desc' },
          selection.targetExt !== ''
            ? '选择或拖入任意名称的 .' + selection.targetExt + ' 文件即可，上传时将自动重命名为上述目标文件。'
            : '选择或拖入任意名称的文件即可，上传时将自动重命名为上述目标文件。',
        ),
      ),
      // ② 核心拖拽上传区
      h('div', {
        className: dropClassName,
        role: file == null ? 'button' : undefined,
        tabIndex: file == null ? (busy ? -1 : 0) : undefined,
        'aria-label': file == null ? '点击选择文件，或将文件拖拽到此处' : undefined,
        onClick: file == null ? () => openFilePicker() : undefined,
        onKeyDown: file == null
          ? (e: { key: string; preventDefault(): void }) => {
            if ((e.key === 'Enter' || e.key === ' ') && !busy) {
              e.preventDefault()
              openFilePicker()
            }
          }
          : undefined,
        onDragEnter: handleDragEnter,
        onDragOver: handleDragOver,
        onDragLeave: handleDragLeave,
        onDrop: handleDrop,
      },
        file == null
          ? [
            h('span', { key: 'ico', className: 'sw-artup-drop-ico', 'aria-hidden': 'true' },
              h(UiIcon, { name: 'upload', size: 20 }),
            ),
            h('div', { key: 't', className: 'sw-artup-drop-t' },
              dragOver ? '松开鼠标立即导入' : '点击选择文件，或将文件拖拽到此处',
            ),
            h('div', { key: 's', className: 'sw-artup-drop-s' },
              selection.targetExt !== ''
                ? '自动重命名保存 · 仅限 .' + selection.targetExt + ' 格式（上限 200 MB）'
                : '自动重命名保存 · 支持任意格式（上限 200 MB）',
            ),
          ]
          : [
            h('div', { key: 'card', className: 'sw-artup-filecard' },
              h('span', { className: 'sw-artup-fileico', 'aria-hidden': 'true' }, pickedKind?.ico ?? '📦'),
              h('div', { className: 'sw-artup-filemeta' },
                h('div', { className: 'sw-artup-filename', title: file.name }, file.name),
                h('div', { className: 'sw-artup-filesub' },
                  h('span', null, sizeText(file.size)),
                  pickedKind != null ? h('span', null, '· ' + pickedKind.label) : null,
                  reading
                    ? h('span', { className: 'sw-artup-reading' },
                      h('span', { className: 'sw-spin', 'aria-hidden': 'true' }),
                      '读取中…',
                    )
                    : null,
                ),
              ),
              h('div', { className: 'sw-artup-fileacts' },
                h('button', {
                  type: 'button',
                  className: 'sw-mini sw-artup-act',
                  disabled: busy,
                  onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); openFilePicker() },
                }, '更换文件'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini sw-artup-act is-remove',
                  disabled: busy,
                  onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); clearFile() },
                }, '移除'),
              ),
            ),
            selection.canUpload && selection.willAutoRename
              ? h('div', { key: 'rename', className: 'sw-artup-rename', role: 'status' },
                h('span', { className: 'sw-artup-badge is-auto' }, '自动改名'),
                h('span', { className: 'sw-artup-rename-map' },
                  h('span', { className: 'sw-artup-rename-src', title: file.name }, file.name),
                  h('span', { className: 'sw-artup-rename-arrow', 'aria-hidden': 'true' }, '→'),
                  h('span', { className: 'sw-artup-rename-dst', title: selection.targetName }, selection.targetName),
                ),
              )
              : null,
            selection.canUpload && !selection.willAutoRename
              ? h('div', { key: 'ok', className: 'sw-artup-ok', role: 'status' },
                h('span', { className: 'sw-artup-ok-ico', 'aria-hidden': 'true' }, h(UiIcon, { name: 'check', size: 14 })),
                h('span', null, '文件名与格式已匹配，可直接上传'),
              )
              : null,
            !selection.canUpload
              ? h('div', { key: 'valerr', className: 'sw-artup-err', role: 'alert' }, selection.error)
              : null,
            multiNotice !== ''
              ? h('div', { key: 'multi', className: 'sw-artup-multi', role: 'status' }, multiNotice)
              : null,
            h('div', { key: 'hint', className: 'sw-artup-drop-hint' },
              dragOver ? '松开鼠标立即替换当前文件' : '也可直接将新文件拖入此处替换',
            ),
          ],
      ),
      // ③ 版本备注输入区
      h('div', { className: 'sw-artup-note' },
        h('label', { className: 'sw-artup-note-lbl', htmlFor: noteInputId }, '修改备注（选填）'),
        h('input', {
          id: noteInputId,
          type: 'text',
          className: 'sw-input sw-artup-note-in',
          maxLength: 500,
          disabled: busy,
          value: note,
          placeholder: file != null ? '留空默认：上传替换：' + file.name : '输入本次上传覆盖原因（选填）…',
          'aria-label': '上传覆盖修改备注',
          onChange: (e: { target: { value: string } }) => setNote(e.target.value),
        }),
      ),
      err === '' ? null : h('div', { className: 'sw-artup-err', role: 'alert' }, err),
    ),
  )
}
