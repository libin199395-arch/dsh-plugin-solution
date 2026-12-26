/**
 * 内容版本中心（v0.29.0 B0/B1）：节点版本 + 合稿版本。
 *
 * 设计口径（docs/导入方案与合稿版本-设计.md §3）：
 *  - 节点版本：全项目总览 → 选节点 → 版本链 → 查看 / 任选两版红字对比 / 回滚（回滚=新版本）；
 *  - 合稿版本：每次合稿成功一版整册快照 → 看正文 / 两版对比 / 组成变化 / 重出 / 整册回退。
 *
 * 本页是 Work 的整页视图（不是 Sheet 弹层）：窄侧栏下自动退化成上下布局。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet, apiPost } from './http.js'
import {
  hasDshmFileLocationBridge,
  hasDshmFilePreviewBridge,
  invokeDshmFileLocation,
  invokeDshmFilePreview,
  isMobileOrTabletShareEnv,
  joinClientPath,
} from './dshm-file.js'
import { resolveCompareVersionChange, resolveInitialComparePair } from './workbench-history.js'
export {
  resolveCompareVersionChange,
  resolveInitialComparePair,
  type InitialComparePairInput,
  type InitialComparePairResult,
} from './workbench-history.js'
import { RedlineView } from './redline-render.js'
export { RedlineView, type RedlineVersionOption, type RedlineViewProps } from './redline-render.js'
import {
  ArtPreview,
  contentMediaUrl,
  localizeInfoList,
} from './mdview.js'
import { AlertBanner, HScrollBar, ImageLightbox, InfoHelpButton, useMobileNarrow, type Mod } from './ui-shared.js'
import { SplitModalSearchInput, SplitModalWinControls, SplitRowMoreMenu } from './split-modal-shell.js'
import { UiBadge, UiButton, UiEmptyState, UiSegmented } from './ui-primitives.js'
import { UiSelectMenu } from './ui-select-menu.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { useMediaQueryMatch } from './version-diff-header.js'
import { computeTreeHeadingNumbers, formatTreeHeadingNum, isPreludeHeadingItem, orderedModChildren } from '../headingnum.js'
import {
  computeModTreeFoldState, getModTreeFoldLabels, stepCollapseModTree, stepExpandModTree,
  type ModTreeFoldNode,
} from './work-tree.js'
import { pushRecentVersionNote } from './version-note.js'
import {
  buildCompareVersionOptions,
  buildVersionMediaSha1Map,
  createVersionImageResolver,
  findUnarchivedImageRels,
  fmtVersionAt as fmtAt,
  fmtVersionBytes as fmtBytes,
  ImageCompareLightbox,
  isPreviewableImageOutput,
  renderFullscreenSvgIcon,
  versionOutcomeText as outcomeText,
  VersionSvgComparePanel,
  VersionSvgPreview,
  type ImageComparePair,
  type VersionMediaSnapItem,
} from './version-svg-preview.js'
import {
  COVER_VERSION_DISPLAY_LABEL,
  COVER_VERSION_UNIT_ID,
  CoverWarningsButton,
  VersionCoverComparePanel,
  VersionCoverPreviewPanel,
  resolveCoverComparePair,
  type CoverVersionPreviewMode,
} from './version-cover-preview.js'
import type { DocFormatRecord } from '../formatlib.js'
import { splitPendingTips } from '../pendingtips.js'

interface NodeStat {
  id: string
  title: string
  parent: string | null
  parentTitle: string
  status: string
  confirmed: boolean
  hasOutput: boolean
  form?: boolean
  isCover?: boolean
  current: number
  confirmedVersion: number | null
  count: number
  bytes: number
  lastAt: string
  lastOutcome: string
  lastNote?: string
  notes?: string[]
}

interface Overview {
  ok?: boolean
  error?: string
  nodes?: NodeStat[]
  totalVersions?: number
  totalBytes?: number
  errors?: string[]
}

interface VersionRow { n: number; sha1: string; bytes: number; at: string; attempt: number; outcome: string; note?: string; coverId?: string; coverName?: string; assetCount?: number; mediaSnapshots?: VersionMediaSnapItem[] }
interface VersionList { ok?: boolean; id?: string; error?: string; output?: string; isFile?: boolean; isForm?: boolean; isCover?: boolean; current?: number; confirmed?: number | null; versions?: VersionRow[] }
interface TextResp { ok?: boolean; error?: string; text?: string; n?: number }

export interface VersionsInitialCompareReq {
  seq: number
  nodeId: string
  fromVersion?: number
  toVersion?: number
  changedUnits?: Array<{ unitId: string; fromVersion?: number; toVersion?: number }>
}

export interface VersionsPageProps {
  dir: string
  toast: (s: string) => void
  onBack: () => void
  /** 可选：项目章节目录树（传入时左栏按章节目录树渲染，缺省回退平铺列表） */
  mods?: Mod[]
  /** 可选：章节与节点层级编号（tree 用于左侧目录树，detail 用于中间标题行） */
  headingNums?: { tree?: Record<string, string>; detail?: Record<string, string> }
  /** 可选：打开时自动定位并选中的节点 ID（如从节点详情页「版本管理」进入） */
  initialNodeId?: string
  /** 可选：打开时直接拉起指定节点 vA→vB 版本对比请求（支持批量变更节点筛选与逐节连看） */
  initialCompareReq?: VersionsInitialCompareReq | null
  /** 可选：回滚或右侧直接编辑归档新版本后通知外层刷新主看板与节点正文 */
  onContentChanged?: () => void
  /** 可选：外部透传的当前项目生效格式（缺省自动按 dir 加载并监听格式切换） */
  docFormat?: DocFormatRecord | null
  /** 可选：桌面端全屏态（与导入方案一致） */
  fullscreen?: boolean
  /** 可选：切换桌面端全屏态 */
  onToggleFullscreen?: () => void
  /** 可选：直达对比模式状态变化通知（供外层壳同步隐藏/恢复底层版本管理大窗口，不卸载组件） */
  onDirectCompareChange?: (direct: boolean) => void
}

const VERSIONS_FULLSCREEN_KEY = 'sw-versions-fullscreen'

/** 读取版本管理桌面全屏偏好（与导入方案一致） */
export function readVersionsFullscreenPref(storage?: { getItem(k: string): string | null } | null): boolean {
  try {
    const s = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
    return s?.getItem(VERSIONS_FULLSCREEN_KEY) === '1'
  } catch {
    return false
  }
}

/** 写入版本管理桌面全屏偏好 */
export function writeVersionsFullscreenPref(
  on: boolean,
  storage?: { setItem(k: string, v: string): void; removeItem(k: string): void } | null,
): void {
  try {
    const s = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
    if (s == null) return
    if (on) s.setItem(VERSIONS_FULLSCREEN_KEY, '1')
    else s.removeItem(VERSIONS_FULLSCREEN_KEY)
  } catch { /* 隐私模式忽略 */ }
}

interface MergeRow {
  n: number
  at: string
  mergedSha1: string
  mergedBytes: number
  docxBytes: number
  docxName: string
  nodeCount: number
  warnings: string[]
  nodes: Array<{ id: string; n: number; sha1: string }>
  /** 与哪一版内容相同（合稿正文 sha1 相同） */
  sameAs?: number
}

const SHORT_LANDSCAPE_MQ = '(max-width: 960px) and (max-height: 520px)'

function hasValidCompareReq(req?: VersionsInitialCompareReq | null): boolean {
  return req != null && (req.nodeId ?? '').trim() !== ''
}

export function VersionsPage(props: VersionsPageProps): unknown {
  const isMobile = useMobileNarrow(768)
  const isShortLandscape = useMediaQueryMatch(SHORT_LANDSCAPE_MQ)
  const isCompactMobile = isMobile || isShortLandscape
  const initialDirectCompare = hasValidCompareReq(props.initialCompareReq)
  const [directCompareMode, setDirectCompareModeState] = useState<boolean>(() => initialDirectCompare)
  const directCompareModeRef = useRef(directCompareMode)
  directCompareModeRef.current = directCompareMode
  /** 记录用户是否处于主动打开的完整版本管理浏览态（无 initialCompareReq 进入，或主动点了「版本管理」按钮） */
  const userBrowsingFullRef = useRef(!initialDirectCompare)
  const onDirectCompareChangeRef = useRef(props.onDirectCompareChange)
  onDirectCompareChangeRef.current = props.onDirectCompareChange
  const setDirectCompareMode = (next: boolean): void => {
    directCompareModeRef.current = next
    setDirectCompareModeState(next)
    onDirectCompareChangeRef.current?.(next)
  }
  const initialTargetNodeId = (props.initialCompareReq?.nodeId ?? props.initialNodeId ?? '').trim()
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>(() => (initialTargetNodeId !== '' ? 'detail' : 'list'))
  const [tab, setTab] = useState<'nodes' | 'merge'>('nodes')
  const [ov, setOv] = useState<Overview | null>(null)
  const [ovErr, setOvErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<'all' | 'multi'>('all')
  const [outcomeFilter, setOutcomeFilter] = useState<string>('all')
  const [verRowMenuN, setVerRowMenuN] = useState<number | null>(null)
  const [mergeRowMenuN, setMergeRowMenuN] = useState<number | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [sel, setSel] = useState(() => initialTargetNodeId)
  const selRef = useRef(sel)
  selRef.current = sel
  const appliedCompareSeqRef = useRef(0)
  const [detailReloadSeq, setDetailReloadSeq] = useState(0)
  const [pendingAutoCompare, setPendingAutoCompare] = useState<{
    nodeId: string
    fromVersion?: number
    toVersion?: number
  } | null>(null)
  const [batchFilterUnits, setBatchFilterUnits] = useState<Array<{
    unitId: string
    fromVersion?: number
    toVersion?: number
  }>>([])
  const [onlyBatchChanged, setOnlyBatchChanged] = useState(false)
  const batchFilterMap = useMemo(
    () => new Map(batchFilterUnits.map((u) => [u.unitId, u])),
    [batchFilterUnits],
  )
  const batchFilterMapRef = useRef(batchFilterMap)
  batchFilterMapRef.current = batchFilterMap
  const batchFilterActive = onlyBatchChanged && batchFilterUnits.length >= 2
  const [detail, setDetail] = useState<VersionList | null>(null)
  const [detailErr, setDetailErr] = useState('')
  const [selectedVerN, setSelectedVerN] = useState<number>(0)
  const [coverRenderMode, setCoverRenderMode] = useState<CoverVersionPreviewMode>('values')
  const [coverWarnings, setCoverWarnings] = useState<string[]>([])
  useEffect(() => {
    setCoverWarnings([])
  }, [sel, selectedVerN])
  const [reading, setReading] = useState<{ n: number; text: string } | null>(null)
  const [readLoading, setReadLoading] = useState(false)
  const [artZoom, setArtZoom] = useState('')
  const [cmpImgPair, setCmpImgPair] = useState<ImageComparePair | null>(null)
  const readSeqRef = useRef(0)
  /** 遮罩点击防护：从弹层里拖选到遮罩上松手不能关（同 Sheet 的 R11 口径） */
  const maskDown = useRef(false)
  const cmpGuardRef = useRef<{ requestClose: () => void; requestSwitch: (run: () => void) => void; isDirty: () => boolean } | null>(null)
  const [cmpOpen, setCmpOpen] = useState(false)
  const cmpOpenRef = useRef(cmpOpen)
  cmpOpenRef.current = cmpOpen
  const [cmpUpgradeNotice, setCmpUpgradeNotice] = useState<{ aiVer: number; latestVer: number } | null>(null)
  const closeCmp = (): void => {
    setCmpOpen(false)
    setCmpUpgradeNotice(null)
    if (directCompareModeRef.current) {
      props.onBack()
    }
  }
  const requestCloseCmp = (): void => {
    if (cmpGuardRef.current != null) {
      cmpGuardRef.current.requestClose()
      return
    }
    closeCmp()
  }
  const openFullVersionsFromCompare = (): void => {
    const switchToFull = (): void => {
      userBrowsingFullRef.current = true
      setDirectCompareMode(false)
      setCmpOpen(false)
      setCmpUpgradeNotice(null)
    }
    if (cmpGuardRef.current != null) {
      cmpGuardRef.current.requestSwitch(switchToFull)
      return
    }
    switchToFull()
  }
  const [cmpFullscreen, setCmpFullscreen] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('sw-diff-fullscreen') === '1' } catch { return false }
  })
  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('sw-diff-fullscreen', cmpFullscreen ? '1' : '0') } catch { /* ignore */ }
  }, [cmpFullscreen])
  const [cmpA, setCmpA] = useState(0)
  const [cmpB, setCmpB] = useState(0)
  const [cmpText, setCmpText] = useState<{ a: string; b: string } | null>(null)
  const [cmpErr, setCmpErr] = useState('')
  const [cmpBusy, setCmpBusy] = useState(false)
  const [confirmN, setConfirmN] = useState(0)
  const [restoreNote, setRestoreNote] = useState('')
  const [noteEditN, setNoteEditN] = useState<number | null>(null)
  const [noteEditVal, setNoteEditVal] = useState('')
  const [noteEditBusy, setNoteEditBusy] = useState(false)
  const [openingVer, setOpeningVer] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  /** 版本正文缓存：n → text（对比/查看共用，避免来回请求） */
  const textCache = useRef<Map<number, string>>(new Map())

  const isTransientFetchErr = (msg: string): boolean => /failed to fetch|networkerror|load failed|fetch failed/i.test(msg)
  const formatOverviewErr = (msg: string): string => (
    isTransientFetchErr(msg) ? '无法连接本地服务，请稍后重试或刷新窗口' : msg
  )

  const loadOv = async (): Promise<void> => {
    setLoading(true); setOvErr('')
    const url = API + '/versions/overview?dialog=' + encodeURIComponent(props.dir)
    try {
      let j: Overview
      try {
        j = await apiGet<Overview>(url)
      } catch (firstErr) {
        const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr)
        if (!isTransientFetchErr(firstMsg)) throw firstErr
        // 瞬时网络抖动（如 Failed to fetch）自动静默重试 1 次
        await new Promise<void>((resolve) => { setTimeout(resolve, 450) })
        j = await apiGet<Overview>(url)
      }
      if (j.ok !== true) { setOvErr(String(j.error ?? '请求失败')); return }
      setOv(j)
      setSel((cur) => {
        const list = j.nodes ?? []
        const initId = (props.initialCompareReq?.nodeId ?? props.initialNodeId ?? '').trim()
        if (cur !== '' && list.some((x) => x.id === cur)) return cur
        if (initId !== '' && list.some((x) => x.id === initId)) return initId
        const first = list.find((x) => x.count > 0) ?? list[0]
        return first?.id ?? ''
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setOvErr(formatOverviewErr(msg))
    } finally { setLoading(false) }
  }

  useEffect(() => { void loadOv() }, [props.dir])

  useEffect(() => {
    const initId = (props.initialNodeId ?? '').trim()
    if (initId !== '') {
      setTab('nodes')
      setSel(initId)
      setMobilePane('detail')
    }
  }, [props.initialNodeId])

  useEffect(() => {
    const req = props.initialCompareReq
    if (req == null) {
      if (directCompareModeRef.current) setDirectCompareMode(false)
      userBrowsingFullRef.current = true
      return
    }
    if (!req.nodeId || req.seq <= appliedCompareSeqRef.current) return
    appliedCompareSeqRef.current = req.seq
    const targetId = req.nodeId.trim()
    if (targetId === '') return
    if (!userBrowsingFullRef.current) {
      setDirectCompareMode(true)
    }
    setTab('nodes')
    setSel(targetId)
    setMobilePane('detail')
    const batch = Array.isArray(req.changedUnits) && req.changedUnits.length >= 2
      ? req.changedUnits.filter((u) => u != null && typeof u.unitId === 'string' && u.unitId.trim() !== '')
      : []
    if (batch.length >= 2) {
      setBatchFilterUnits(batch)
      setOnlyBatchChanged(true)
    } else {
      setBatchFilterUnits([])
      setOnlyBatchChanged(false)
    }
    setPendingAutoCompare({
      nodeId: targetId,
      fromVersion: req.fromVersion,
      toVersion: req.toVersion,
    })
    setDetailReloadSeq((s) => s + 1)
    void loadOv()
  }, [props.initialCompareReq])

  /** 直达对比模式下若拉取节点版本链失败，自动退出直达态切入版本管理展示明确错误，避免卡死 */
  useEffect(() => {
    if (!directCompareMode) return
    if (detailErr !== '') {
      setPendingAutoCompare(null)
      setDirectCompareMode(false)
    }
  }, [directCompareMode, detailErr])

  /** 选中节点 → 拉版本链并自动在右侧内嵌加载最新版本 */
  useEffect(() => {
    if (sel === '') { setDetail(null); setSelectedVerN(0); setReading(null); setCmpUpgradeNotice(null); return }
    let stop = false
    setDetail(null); setDetailErr(''); setSelectedVerN(0); setReading(null); setReadLoading(false)
    setOutcomeFilter('all'); setVerRowMenuN(null)
    setCmpOpen(false); setCmpUpgradeNotice(null); setCmpText(null); setConfirmN(0); setRestoreNote(''); setNoteEditN(null); setNoteEditVal(''); setOpeningVer(null)
    textCache.current = new Map()
    void (async () => {
      try {
        const j = await apiGet<VersionList>(API + '/unit/versions?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel))
        if (stop) return
        if (j.ok !== true) { setDetailErr(String(j.error ?? '读不到版本历史')); return }
        setDetail(j)
        const vs = [...(j.versions ?? [])].sort((a, b) => a.n - b.n)
        const bRec = batchFilterMapRef.current.get(sel)
        const initPair = resolveInitialComparePair({
          versionNumbers: vs.map((v) => v.n),
          currentVersion: j.current,
          fromVersion: bRec?.fromVersion,
          toVersion: bRec?.toVersion,
        })
        if (initPair != null) {
          setCmpA(initPair.left); setCmpB(initPair.right)
        } else if (vs.length === 1) {
          setCmpA(vs[0].n); setCmpB(vs[0].n)
        }
        const initN = j.current ?? vs[vs.length - 1]?.n ?? 0
        if (initN > 0) {
          setSelectedVerN(initN)
          if (j.isFile !== true && j.isCover !== true && sel !== COVER_VERSION_UNIT_ID) {
            const seq = ++readSeqRef.current
            setReadLoading(true)
            try {
              const r = await apiGet<TextResp>(API + '/unit/version?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel) + '&n=' + String(initN))
              if (stop || readSeqRef.current !== seq) return
              if (r.ok === true) {
                const txt = String(r.text ?? '')
                textCache.current.set(initN, txt)
                setReading({ n: initN, text: txt })
              } else {
                setErr(String(r.error ?? '读版本失败'))
              }
            } catch (e) {
              if (!stop && readSeqRef.current === seq) setErr(e instanceof Error ? e.message : String(e))
            } finally {
              if (!stop && readSeqRef.current === seq) setReadLoading(false)
            }
          }
        }
      } catch (e) {
        if (!stop) setDetailErr(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => { stop = true }
  }, [sel, props.dir, detailReloadSeq])

  const nodes = ov?.nodes ?? []
  const fallbackNums = useMemo(
    () => (Array.isArray(props.mods) && props.mods.length > 0 ? computeTreeHeadingNumbers(props.mods) : null),
    [props.mods],
  )
  const treeNums = props.headingNums?.tree != null && Object.keys(props.headingNums.tree).length > 0
    ? props.headingNums.tree
    : fallbackNums?.tree
  const detailNums = props.headingNums?.detail != null && Object.keys(props.headingNums.detail).length > 0
    ? props.headingNums.detail
    : fallbackNums?.detail
  const statById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])
  const hasTree = Array.isArray(props.mods) && props.mods.length > 0

  type VcTreeLeaf = NodeStat & { readonly boardOrder?: number }
  type VcTreeMod = {
    id: string
    title: string
    doc?: boolean
    readonly boardOrder?: number
    leaves: VcTreeLeaf[]
    children: VcTreeMod[]
  }

  const shown = useMemo(() => nodes.filter((n) => {
    if (batchFilterActive && !batchFilterMap.has(n.id)) return false
    if (only === 'multi' && n.count < 2) return false
    const k = q.trim().toLowerCase()
    if (k === '') return true
    const num = treeNums?.[n.id] ?? detailNums?.[n.id] ?? ''
    const hay = num + ' ' + n.title + ' ' + n.parentTitle + ' ' + (Array.isArray(n.notes) ? n.notes.join(' ') : '')
    return hay.toLowerCase().includes(k)
  }), [nodes, q, only, treeNums, detailNums, batchFilterActive, batchFilterMap])

  const filteredTree = useMemo<VcTreeMod[]>(() => {
    if (!hasTree || props.mods == null) return []
    const k = q.trim().toLowerCase()
    const matchLeaf = (stat: NodeStat, ancMatch: boolean): boolean => {
      if (batchFilterActive && !batchFilterMap.has(stat.id)) return false
      if (only === 'multi' && stat.count < 2) return false
      if (k === '' || ancMatch) return true
      const num = treeNums?.[stat.id] ?? detailNums?.[stat.id] ?? ''
      const hay = num + ' ' + stat.title + ' ' + stat.parentTitle + ' ' + (Array.isArray(stat.notes) ? stat.notes.join(' ') : '')
      return hay.toLowerCase().includes(k)
    }
    const walk = (list: Mod[], ancMatch: boolean): VcTreeMod[] => {
      const out: VcTreeMod[] = []
      for (const m of list) {
        const mNum = treeNums?.[m.id] ?? ''
        const mHit = ancMatch || (k !== '' && (mNum + ' ' + m.title).toLowerCase().includes(k))
        const leaves: VcTreeLeaf[] = []
        for (const tn of m.nodes) {
          const st = statById.get(tn.id)
          if (st == null) continue
          if (matchLeaf(st, mHit)) {
            leaves.push(tn.boardOrder != null ? { ...st, boardOrder: tn.boardOrder } : st)
          }
        }
        const children = walk(m.children, mHit)
        if (leaves.length > 0 || children.length > 0) {
          out.push({
            id: m.id,
            title: m.title,
            doc: m.doc,
            ...(m.boardOrder != null ? { boardOrder: m.boardOrder } : {}),
            leaves,
            children,
          })
        }
      }
      return out
    }
    return walk(props.mods, false)
  }, [hasTree, props.mods, q, only, statById, treeNums, detailNums, batchFilterActive, batchFilterMap])

  // 选中节点变更时确保其祖先章节处于展开状态
  useEffect(() => {
    if (!hasTree || sel === '' || props.mods == null) return
    const pathIds: string[] = []
    const findAnc = (list: Mod[], acc: string[]): boolean => {
      for (const m of list) {
        const nextAcc = [...acc, m.id]
        if (m.nodes.some((n) => n.id === sel)) {
          pathIds.push(...nextAcc)
          return true
        }
        if (findAnc(m.children, nextAcc)) return true
      }
      return false
    }
    if (findAnc(props.mods, []) && pathIds.length > 0) {
      setCollapsed((prev) => {
        let changed = false
        const next = { ...prev }
        for (const id of pathIds) {
          if (next[id] === true) { next[id] = false; changed = true }
        }
        return changed ? next : prev
      })
    }
  }, [hasTree, sel, props.mods])

  const selStat = nodes.find((n) => n.id === sel) ?? null
  const isCoverNode = sel === COVER_VERSION_UNIT_ID || detail?.isCover === true || selStat?.isCover === true
  const isFormNode = !isCoverNode && (detail?.isForm === true || selStat?.form === true)
  const coverStat = useMemo(() => nodes.find((n) => n.id === COVER_VERSION_UNIT_ID) ?? null, [nodes])
  const coverShown = useMemo(() => {
    if (coverStat == null) return null
    if (batchFilterActive && !batchFilterMap.has(COVER_VERSION_UNIT_ID)) return null
    if (only === 'multi' && coverStat.count < 2) return null
    const k = q.trim().toLowerCase()
    if (k === '') return coverStat
    const hay = '文档封面 封面 ' + coverStat.title + ' ' + (Array.isArray(coverStat.notes) ? coverStat.notes.join(' ') : '')
    return hay.toLowerCase().includes(k) ? coverStat : null
  }, [coverStat, only, q, batchFilterActive, batchFilterMap])
  const [formLabels, setFormLabels] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!isFormNode || sel === '') { setFormLabels({}); return }
    let alive = true
    void apiGet<{ ok?: boolean; form?: { fields?: Array<{ key?: unknown; label?: unknown }> } }>(
      API + '/unit/form?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel),
    )
      .then((j) => {
        if (!alive) return
        const m: Record<string, string> = {}
        for (const f of j.form?.fields ?? []) {
          if (typeof f.key !== 'string' || f.key === '') continue
          if (typeof f.label !== 'string' || f.label.trim() === '') continue
          m[f.key] = f.label.trim()
        }
        setFormLabels(m)
      })
      .catch(() => { /* 读不到就回退显示变量键，不挡阅读 */ })
    return () => { alive = false }
  }, [isFormNode, props.dir, sel])

  const getText = async (n: number): Promise<string> => {
    const hit = textCache.current.get(n)
    if (hit != null) return hit
    const j = await apiGet<TextResp>(API + '/unit/version?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel) + '&n=' + String(n))
    if (j.ok !== true) throw new Error(String(j.error ?? '读版本失败'))
    const text = String(j.text ?? '')
    textCache.current.set(n, text)
    return text
  }

  const openVersionFile = async (n: number): Promise<void> => {
    if (openingVer != null) return
    setOpeningVer(n); setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; name?: string; path?: string; via?: string; error?: string }>(API + '/unit/version/open', {
        dialog: props.dir, id: sel, n, clientBridge: hasDshmFilePreviewBridge(),
      })
      if (j.ok !== true) { setErr(String(j.error ?? '打开版本文件失败')); return }
      if (j.via === 'dshm-bridge') {
        const r = invokeDshmFilePreview(String(j.path ?? ''))
        if (!r.ok) { setErr(r.error); return }
        props.toast('正在打开系统预览 v' + String(n) + (j.name != null && j.name !== '' ? '：' + j.name : ''))
        return
      }
      props.toast('已用系统程序打开 v' + String(n) + (j.name != null && j.name !== '' ? '：' + j.name : ''))
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally { setOpeningVer(null) }
  }

  const selectVersion = async (n: number): Promise<void> => {
    setSelectedVerN(n)
    setErr('')
    if (detail?.isFile === true || isCoverNode) { setReading(null); return }
    const hit = textCache.current.get(n)
    if (hit != null) {
      setReading({ n, text: hit })
      return
    }
    const seq = ++readSeqRef.current
    setReadLoading(true)
    try {
      const text = await getText(n)
      if (readSeqRef.current !== seq) return
      setReading({ n, text })
    } catch (e) {
      if (readSeqRef.current === seq) setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (readSeqRef.current === seq) setReadLoading(false)
    }
  }

  const isPreviewImageFile = detail?.isFile === true && isPreviewableImageOutput(detail.output)
  const isNonPreviewFile = detail?.isFile === true && !isPreviewImageFile

  const exitDirectOnCompareFailure = (msg: string): void => {
    if (directCompareModeRef.current && !cmpOpenRef.current) {
      props.toast(msg)
      setDirectCompareMode(false)
    }
  }

  const runCompare = async (
    pair?: { a: number; b: number },
    upgradeNotice?: { aiVer: number; latestVer: number } | null,
  ): Promise<void> => {
    const aN = pair?.a ?? cmpA
    const bN = pair?.b ?? cmpB
    if (isCoverNode) {
      const resolved = resolveCoverComparePair(detail?.versions ?? [], aN, bN)
      if (resolved == null) {
        exitDirectOnCompareFailure('当前封面不足 2 个历史版本，无法对比差异，已切入版本管理')
        return
      }
      setCmpA(resolved.left); setCmpB(resolved.right)
      setCmpUpgradeNotice(upgradeNotice ?? null)
      setCmpErr(''); setCmpText(null); setCmpOpen(true)
      return
    }
    if (aN < 1 || bN < 1) {
      exitDirectOnCompareFailure('当前节点不足 2 个历史版本，无法对比差异，已切入版本管理')
      return
    }
    if (pair != null) { setCmpA(aN); setCmpB(bN) }
    if (isPreviewImageFile) {
      setCmpUpgradeNotice(upgradeNotice ?? null)
      setCmpErr(''); setCmpText(null); setCmpOpen(true)
      return
    }
    setCmpBusy(true); setCmpErr('')
    try {
      const [a, b] = await Promise.all([getText(aN), getText(bN)])
      setCmpText({ a, b })
      setCmpUpgradeNotice(upgradeNotice ?? null)
      setCmpOpen(true)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setCmpErr(msg)
      exitDirectOnCompareFailure('加载版本对比失败：' + msg)
    } finally { setCmpBusy(false) }
  }

  /** 目标节点版本详情加载完成后自动触发 vA→vB 差异对比弹窗 */
  useEffect(() => {
    if (pendingAutoCompare == null || detail == null) return
    if (pendingAutoCompare.nodeId !== sel) return
    if (detail.id != null && detail.id !== sel) return
    const req = pendingAutoCompare
    setPendingAutoCompare(null)
    if (isNonPreviewFile) {
      exitDirectOnCompareFailure('该节点为文件类产物，暂不支持正文差异对比，已切入版本管理')
      return
    }
    const batchRec = batchFilterMap.get(sel)
    const resolved = resolveInitialComparePair({
      versionNumbers: (detail.versions ?? []).map((v) => v.n),
      currentVersion: detail.current,
      fromVersion: req.fromVersion ?? batchRec?.fromVersion,
      toVersion: req.toVersion ?? batchRec?.toVersion,
    })
    if (resolved == null) {
      exitDirectOnCompareFailure('当前节点不足 2 个历史版本，无法对比差异，已切入版本管理')
      return
    }
    const upgradeNotice = resolved.upgradedFromAiVersion != null
      ? { aiVer: resolved.upgradedFromAiVersion, latestVer: resolved.right }
      : null
    void runCompare({ a: resolved.left, b: resolved.right }, upgradeNotice)
  }, [detail, sel, pendingAutoCompare, isNonPreviewFile, batchFilterMap])

  const doRestore = async (n: number): Promise<void> => {
    setBusy(true); setErr('')
    try {
      const trimmedNote = restoreNote.trim()
      if (trimmedNote !== '') pushRecentVersionNote(trimmedNote)
      const j = await apiPost<{ ok?: boolean; error?: string; unchanged?: boolean; to?: number }>(API + '/unit/version/restore', {
        dialog: props.dir,
        id: sel,
        n,
        ...(trimmedNote !== '' ? { note: trimmedNote } : {}),
      })
      if (j.ok !== true) { setErr(String(j.error ?? '回滚失败')); return }
      props.toast(j.unchanged === true ? '内容已经是 v' + String(n) + '，无需回滚' : '已回滚到 v' + String(n) + '（并生成一个新版本）')
      setConfirmN(0); setRestoreNote(''); setCmpOpen(false); setCmpUpgradeNotice(null); setCmpText(null)
      textCache.current = new Map()
      props.onContentChanged?.()
      await loadOv()
      // 重新拉当前节点的版本链并自动在右侧切到最新回滚版本
      const r = await apiGet<VersionList>(API + '/unit/versions?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sel))
      if (r.ok === true) {
        setDetail(r)
        const nextCur = r.current ?? j.to ?? 0
        if (nextCur > 0) {
          setSelectedVerN(nextCur)
          if (r.isFile !== true && r.isCover !== true && sel !== COVER_VERSION_UNIT_ID) {
            const text = await getText(nextCur)
            setReading({ n: nextCur, text })
          }
        }
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }

  const saveVersionNote = async (n: number): Promise<void> => {
    if (noteEditBusy || sel === '') return
    setNoteEditBusy(true); setErr('')
    try {
      const clean = noteEditVal.trim()
      const j = await apiPost<{ ok?: boolean; n?: number; note?: string; error?: string }>(API + '/unit/version/note', {
        dialog: props.dir,
        id: sel,
        n,
        note: clean,
      })
      if (j.ok !== true) { setErr(String(j.error ?? '保存备注失败')); return }
      const savedNote = typeof j.note === 'string' ? j.note : clean
      if (savedNote !== '') pushRecentVersionNote(savedNote)
      setDetail((prev) => prev == null ? prev : {
        ...prev,
        versions: (prev.versions ?? []).map((row) => (row.n === n ? { ...row, note: savedNote !== '' ? savedNote : undefined } : row)),
      })
      setNoteEditN(null)
      setNoteEditVal('')
      props.toast(savedNote !== '' ? '已更新 v' + String(n) + ' 修改备注' : '已清空 v' + String(n) + ' 修改备注')
      void loadOv()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally { setNoteEditBusy(false) }
  }

  const [merge, setMerge] = useState<MergeRow[] | null>(null)
  const [mergeErr, setMergeErr] = useState('')
  const [msel, setMsel] = useState(0)
  const [mtext, setMtext] = useState<{ n: number; text: string } | null>(null)
  const [mcmp, setMcmp] = useState<{ from: number; to: number; left: string; right: string; nodes: Array<{ id: string; title: string; fromN: number; toN: number; changed: boolean }> } | null>(null)
  const [mcmpNodesOpen, setMcmpNodesOpen] = useState(true)
  const [mBusy, setMBusy] = useState(false)
  const [mErr, setMErr] = useState('')
  const [restoreView, setRestoreView] = useState<{
    n: number; dryRun: boolean
    items: Array<{ id: string; title: string; action: 'write' | 'unchanged' | 'skip'; reason?: string }>
    counts: { write: number; unchanged: number; skip: number }
  } | null>(null)
  const mergeLoaded = useRef(false)

  // Esc：优先关闭图片/对比子弹窗 → 退出全屏 → 关闭版本管理弹窗（与导入方案一致）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      const active = document.activeElement as HTMLElement | null
      if (active != null && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return
      e.preventDefault()
      e.stopPropagation()
      if (cmpImgPair != null) setCmpImgPair(null)
      else if (artZoom !== '') setArtZoom('')
      else if (cmpOpen) requestCloseCmp()
      else if (mcmp != null) setMcmp(null)
      else if (directCompareModeRef.current) props.onBack()
      else if (!isCompactMobile && props.fullscreen === true && props.onToggleFullscreen != null) props.onToggleFullscreen()
      else props.onBack()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [cmpImgPair, cmpOpen, mcmp, artZoom, directCompareMode, isCompactMobile, props.fullscreen, props.onToggleFullscreen, props.onBack])

  useMobileBackHandler(true, () => props.onBack(), '关闭版本管理', MOBILE_BACK_PRIORITY.MODAL)
  useMobileBackHandler(!directCompareMode && isCompactMobile && mobilePane === 'detail', () => {
    setMobilePane('list')
    setRestoreView(null)
  }, '返回版本列表', MOBILE_BACK_PRIORITY.MODAL_PANE)
  useMobileBackHandler(cmpOpen, () => requestCloseCmp(), '关闭版本对比', MOBILE_BACK_PRIORITY.SUBMODAL)
  useMobileBackHandler(mcmp != null, () => setMcmp(null), '关闭合稿对比', MOBILE_BACK_PRIORITY.SUBMODAL)
  useMobileBackHandler(cmpImgPair != null, () => setCmpImgPair(null), '关闭图片对比', MOBILE_BACK_PRIORITY.LIGHTBOX)

  const loadMerge = async (): Promise<void> => {
    setMergeErr('')
    try {
      const j = await apiGet<{ ok?: boolean; error?: string; versions?: MergeRow[] }>(API + '/merge/versions?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) { setMergeErr(String(j.error ?? '读不到合稿版本')); setMerge([]); return }
      setMerge(Array.isArray(j.versions) ? j.versions : [])
    } catch (e) {
      setMergeErr(e instanceof Error ? e.message : String(e))
      setMerge([])
    }
  }

  /** 合稿版本：切到该页签时懒加载一次（B1） */
  useEffect(() => {
    if (tab !== 'merge' || mergeLoaded.current) return
    mergeLoaded.current = true
    void loadMerge()
  }, [tab, props.dir])

  const openMergeRead = async (n: number): Promise<void> => {
    setMBusy(true); setMErr('')
    try {
      const j = await apiGet<{ ok?: boolean; error?: string; text?: string }>(API + '/merge/version?dialog=' + encodeURIComponent(props.dir) + '&n=' + String(n))
      if (j.ok !== true) { setMErr(String(j.error ?? '读合稿版本失败')); return }
      setMtext({ n, text: String(j.text ?? '') })
      setMcmp(null)
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) } finally { setMBusy(false) }
  }

  const compareMerge = async (n: number, prev: number): Promise<void> => {
    if (prev < 1) return
    setMBusy(true); setMErr('')
    try {
      const j = await apiGet<{
        ok?: boolean; error?: string; leftText?: string; rightText?: string
        nodeChanges?: Array<{ id: string; title: string; fromN: number; toN: number; changed: boolean }>
      }>(API + '/merge/diff?dialog=' + encodeURIComponent(props.dir) + '&from=' + String(prev) + '&to=' + String(n))
      if (j.ok !== true) { setMErr(String(j.error ?? '对比失败')); return }
      setMcmp({
        from: prev, to: n,
        left: String(j.leftText ?? ''), right: String(j.rightText ?? ''),
        nodes: Array.isArray(j.nodeChanges) ? j.nodeChanges : [],
      })
      setMtext(null)
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) } finally { setMBusy(false) }
  }

  const rebuildMerge = async (n: number): Promise<void> => {
    setMBusy(true); setMErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; name?: string }>(API + '/merge/version/rebuild', { dialog: props.dir, n })
      if (j.ok !== true) { setMErr(String(j.error ?? '重出失败')); return }
      props.toast('已用 v' + String(n) + ' 的快照重出：' + String(j.name ?? ''))
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) } finally { setMBusy(false) }
  }

  const openOutputDir = async (): Promise<void> => {
    setMErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; path?: string; via?: string }>(API + '/unit/open-dir', {
        dialog: props.dir,
        dir: joinClientPath(props.dir, '成果'),
        clientBridge: hasDshmFileLocationBridge(),
      })
      if (j.ok !== true) { setMErr(String(j.error ?? '打不开成果目录')); return }
      if (j.via === 'dshm-bridge') {
        const r = invokeDshmFileLocation(String(j.path ?? ''))
        if (!r.ok) { setMErr(r.error); return }
        props.toast('已在系统文件管理中定位成果目录')
      }
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) }
  }

  /** 整册回退：先 dryRun 看影响面，再二次确认 */
  const previewRestore = async (n: number): Promise<void> => {
    setMBusy(true); setMErr('')
    try {
      const j = await apiPost<{
        ok?: boolean; error?: string
        items?: Array<{ id: string; title: string; action: 'write' | 'unchanged' | 'skip'; reason?: string }>
        counts?: { write: number; unchanged: number; skip: number }
      }>(API + '/merge/version/restore', { dialog: props.dir, n, dryRun: true })
      if (j.ok !== true) { setMErr(String(j.error ?? '预演失败')); return }
      setRestoreView({ n, dryRun: true, items: j.items ?? [], counts: j.counts ?? { write: 0, unchanged: 0, skip: 0 } })
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) } finally { setMBusy(false) }
  }

  const doRestoreMerge = async (n: number): Promise<void> => {
    setMBusy(true); setMErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; counts?: { write: number; unchanged: number; skip: number } }>(
        API + '/merge/version/restore', { dialog: props.dir, n, dryRun: false },
      )
      if (j.ok !== true) { setMErr(String(j.error ?? '回退失败')); return }
      props.toast('已回退到 v' + String(n) + '：写回 ' + String(j.counts?.write ?? 0) + ' 节（各生成新版本并取消确认）')
      setRestoreView(null); setMcmp(null); setMtext(null)
      await loadMerge(); await loadOv()
    } catch (e) { setMErr(e instanceof Error ? e.message : String(e)) } finally { setMBusy(false) }
  }

  const activeMergeIdx = (merge ?? []).findIndex((m) => m.n === msel)
  const activeMergeRow = activeMergeIdx >= 0 && merge != null ? merge[activeMergeIdx] : null
  const activeMergePrev = activeMergeIdx >= 0 && merge != null && activeMergeIdx < merge.length - 1 ? (merge[activeMergeIdx + 1]?.n ?? 0) : 0

  const desktopTabSeg = h(UiSegmented<'nodes' | 'merge'>, {
    size: 'sm',
    ariaLabel: '版本视图',
    value: tab,
    options: [
      { value: 'nodes', label: '节点' },
      { value: 'merge', label: '合稿' },
    ],
    onChange: (next) => {
      setTab(next)
      setMobilePane('list')
      setVerRowMenuN(null)
      setMergeRowMenuN(null)
    },
  })

  const winControlsEl = h(SplitModalWinControls, {
    help: h(InfoHelpButton, {
      compact: true,
      title: '内容版本说明',
      items: [
        { label: '版本库占用', value: fmtBytes(ov?.totalBytes ?? 0) },
        { label: '章节总数', value: String(nodes.length) + ' 节' },
        '每次生成成功、手动保存或回滚都会新建一版；支持任意两版红字对照与一键回滚。',
      ],
    }),
    fullscreen: props.fullscreen === true,
    onToggleFullscreen: props.onToggleFullscreen,
    onClose: props.onBack,
  })

  const mergeTab = isCompactMobile && mobilePane === 'detail'
    ? h('div', { className: 'sw-vc-body sw-mob-single' },
      h('div', { className: 'sw-vc-merge' },
        h('div', { className: 'sw-mob-backbar' },
          h('button', {
            type: 'button',
            className: 'sw-mob-backbtn',
            onClick: () => { setMobilePane('list'); setRestoreView(null) },
          }, '‹ 返回列表'),
          h('span', { className: 'sw-mob-backtitle' }, '合稿 v' + String(msel || '')),
        ),
        h(HScrollBar, { className: 'sw-vc-mobbar', size: 'sub', fadeBg: 'var(--sw-modal-side, #f8fafc)', 'aria-label': '合稿版本操作条' },
          merge != null && merge.length > 0
            ? h(UiSelectMenu, {
              className: 'sw-vc-selbtn',
              ariaLabel: '切换合稿版本',
              value: String(msel),
              menuMinWidth: 168,
              options: merge.map((m) => ({ value: String(m.n), label: 'v' + String(m.n) + ' · ' + fmtAt(m.at) })),
              onChange: (val: string) => {
                const nextN = Number(val)
                if (nextN > 0) { setMsel(nextN); setRestoreView(null); void openMergeRead(nextN) }
              },
            })
            : null,
          h(UiButton, {
            variant: 'soft',
            size: 'sm',
            disabled: mBusy || activeMergePrev < 1,
            onClick: () => { if (activeMergePrev >= 1) void compareMerge(msel, activeMergePrev) },
          }, '对比上一版'),
          h(UiButton, {
            variant: 'soft',
            size: 'sm',
            disabled: mBusy || msel < 1,
            onClick: () => { if (msel >= 1) void rebuildMerge(msel) },
          }, '重出 docx'),
          h(UiButton, {
            variant: 'danger',
            size: 'sm',
            disabled: mBusy || msel < 1,
            onClick: () => { if (msel >= 1) void previewRestore(msel) },
          }, '整册回退'),
        ),
        mErr !== '' ? h('div', { className: 'sw-warn', style: { margin: '8px 10px 0' } }, mErr) : null,
        restoreView != null
          ? h('div', { className: 'sw-vc-cmpbox' },
            h('div', { className: 'sw-vc-reader-h' },
              h('b', null, '整册回退预演：v' + String(restoreView.n)),
              h('span', { className: 'sw-hint' }, '会写回 ' + String(restoreView.counts.write) + ' 节 · 没变 ' + String(restoreView.counts.unchanged) + ' 节 · 跳过 ' + String(restoreView.counts.skip) + ' 节'),
              h('span', { className: 'sw-grow' }),
              h('button', { className: 'sw-mini', onClick: () => setRestoreView(null) }, '取消'),
            ),
            h('div', { className: 'sw-vc-restore' },
              h('div', { className: 'sw-hint' }, '回退会逐节写回并各生成一个新版本、取消确认；正在生成中的节会跳过。'),
              ...restoreView.items.filter((x) => x.action !== 'unchanged').slice(0, 120).map((x) => h('div', { className: 'sw-vc-nodechg-row', key: x.id },
                h('span', { className: 'sw-vc-nodechg-t', title: x.id }, x.title || x.id),
                h('span', { className: x.action === 'write' ? 'sw-imp-badge sw-imp-changed' : 'sw-imp-badge' }, x.action === 'write' ? '会写回' : '跳过'),
                x.reason != null ? h('span', { className: 'sw-hint' }, x.reason) : null,
              )),
            ),
            h('div', { className: 'sw-imp-applybar' },
              h('span', { className: 'sw-grow' }),
              h('button', { className: 'sw-mini danger', disabled: mBusy || restoreView.counts.write === 0, onClick: () => { void doRestoreMerge(restoreView.n) } },
                mBusy ? '回退中…' : '确认回退 ' + String(restoreView.counts.write) + ' 节'),
            ),
          )
          : mBusy && mtext == null
            ? h('div', { className: 'sw-vc-empty' }, '正在读取合稿正文…')
            : mtext == null
              ? h('div', { className: 'sw-vc-empty' }, '未读取到合稿正文')
              : h('div', { className: 'sw-vc-reader-b' },
                h(ArtPreview, { text: mtext.text, dir: props.dir, onPreview: setArtZoom })),
      ),
    )
    : isCompactMobile
      ? h('div', { className: 'sw-vc-body sw-mob-single' },
        h('div', { className: 'sw-vc-merge' },
          h('div', { className: 'sw-vc-hero sw-vc-mid-h' },
            h('div', { className: 'sw-vc-hero-t' }, '合稿版本'),
            h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flex: 'none' } },
              isMobileOrTabletShareEnv() ? null : h('button', { type: 'button', className: 'sw-mini', onClick: () => { void openOutputDir() } }, '打开成果目录'),
              h(InfoHelpButton, {
                compact: true,
                title: '合稿版本说明',
                items: [
                  '每次合稿成功自动归档一版：包含合稿正文、排版规格、成品 Word 与各节快照。',
                  '支持查看正文、两版对照、按历史快照重出 Word 或整册回退。',
                ],
              }),
            ),
          ),
          mergeErr !== '' ? h('div', { className: 'sw-warn', style: { margin: '8px 14px 0' } }, mergeErr) : null,
          mErr !== '' ? h('div', { className: 'sw-warn', style: { margin: '8px 14px 0' } }, mErr) : null,
          merge == null
            ? h('div', { className: 'sw-vc-empty' }, '读取中…')
            : merge.length === 0
              ? h('div', { className: 'sw-vc-empty' }, '还没有合稿版本。下一次合稿成功后会自动记录；存量项目从这一版开始，不追溯。')
              : h('div', { className: 'sw-vc-vlist' },
                merge.map((m) => h('div', {
                  className: 'sw-vc-vrow' + (msel === m.n ? ' on' : ''),
                  key: m.n,
                  onClick: () => {
                    setMsel(m.n)
                    void openMergeRead(m.n)
                    setMobilePane('detail')
                  },
                },
                  h('span', { className: 'sw-vc-vn' }, 'v' + String(m.n)),
                  h('span', { className: 'sw-vc-vat' }, fmtAt(m.at)),
                  h('span', { className: 'sw-vc-vsize' }, fmtBytes(m.docxBytes)),
                  h('span', { className: 'sw-vc-vkind' }, String(m.nodeCount) + ' 节'),
                  h('span', { className: 'sw-vc-vbadges' },
                    m.warnings.length > 0 ? h('span', { className: 'sw-badge sw-badge-warn', title: m.warnings.join('\n') }, String(m.warnings.length) + ' 提醒') : null,
                    m.sameAs != null ? h('span', { className: 'sw-badge' }, '内容同 v' + String(m.sameAs)) : null,
                  ),
                  h('span', { className: 'sw-grow' }),
                  h('span', { className: 'sw-hint', title: m.docxName }, m.docxName),
                )),
              ),
        ),
      )
      : h('div', { className: 'sw-vc-body' },
        // 左独立悬浮岛：合稿版本列表
        h('div', { className: 'sw-vc-side sw-vc-merge-side' },
          h('div', { className: 'sw-split-side-h' },
            h('div', { className: 'sw-split-side-hl' },
              h('span', { className: 'sw-split-side-t' }, '版本管理'),
            ),
            h('div', { className: 'sw-split-side-acts' }, desktopTabSeg),
          ),
          h('div', { className: 'sw-vc-hero sw-vc-mid-h' },
            h('div', { className: 'sw-vc-hero-t' }, '合稿快照'),
            isMobileOrTabletShareEnv()
              ? null
              : h(UiButton, { size: 'sm', variant: 'soft', onClick: () => { void openOutputDir() } }, '成果目录'),
          ),
          mergeErr !== '' ? h('div', { className: 'sw-warn', style: { margin: '8px 10px 0' } }, mergeErr) : null,
          mErr !== '' ? h('div', { className: 'sw-warn', style: { margin: '8px 10px 0' } }, mErr) : null,
          merge == null
            ? h(UiEmptyState, { compact: true, title: '读取中…' })
            : merge.length === 0
              ? h(UiEmptyState, { compact: true, title: '还没有合稿版本', description: '下一次合稿成功后会自动归档。' })
              : h('div', { className: 'sw-vc-vlist' },
                merge.map((m, i) => {
                  const prevN = i < merge.length - 1 ? (merge[i + 1]?.n ?? 0) : 0
                  const menuOpen = mergeRowMenuN === m.n
                  return h('div', {
                    key: m.n,
                    role: 'button',
                    tabIndex: 0,
                    className: 'sw-vc-vrow' + (msel === m.n ? ' on' : ''),
                    onClick: () => {
                      setMsel(m.n)
                      setRestoreView(null)
                      void openMergeRead(m.n)
                    },
                    onKeyDown: (e: { key: string; preventDefault(): void }) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setMsel(m.n)
                        setRestoreView(null)
                        void openMergeRead(m.n)
                      }
                    },
                  },
                    h('div', { className: 'sw-vc-vrow-top' },
                      h('span', { className: 'sw-vc-vn' }, 'v' + String(m.n)),
                      h('span', { className: 'sw-vc-vkind' }, String(m.nodeCount) + ' 节'),
                      h('span', { className: 'sw-vc-vbadges' },
                        m.warnings.length > 0 ? h(UiBadge, { tone: 'amber', size: 'xs', title: m.warnings.join('\n') }, String(m.warnings.length) + ' 提醒') : null,
                        m.sameAs != null ? h(UiBadge, { tone: 'neutral', size: 'xs' }, '同 v' + String(m.sameAs)) : null,
                      ),
                      h('span', { className: 'sw-vc-vrow-acts' },
                        h(SplitRowMoreMenu, {
                          open: menuOpen,
                          ariaLabel: '合稿 v' + String(m.n) + ' 更多操作',
                          onToggle: () => setMergeRowMenuN((cur) => (cur === m.n ? null : m.n)),
                          onClose: () => setMergeRowMenuN((cur) => (cur === m.n ? null : cur)),
                        },
                          h('button', {
                            type: 'button',
                            className: 'sw-split-more-item',
                            disabled: mBusy || prevN < 1,
                            onClick: () => {
                              setMergeRowMenuN(null)
                              if (prevN >= 1) void compareMerge(m.n, prevN)
                            },
                          }, '与上一版对比'),
                          h('button', {
                            type: 'button',
                            className: 'sw-split-more-item',
                            disabled: mBusy,
                            onClick: () => {
                              setMergeRowMenuN(null)
                              void rebuildMerge(m.n)
                            },
                          }, '按此快照重出 Word'),
                          h('div', { className: 'sw-split-more-sep' }),
                          h('button', {
                            type: 'button',
                            className: 'sw-split-more-item danger',
                            disabled: mBusy,
                            onClick: () => {
                              setMergeRowMenuN(null)
                              setMsel(m.n)
                              void previewRestore(m.n)
                            },
                          }, '整册回退到此版'),
                        ),
                      ),
                    ),
                    h('div', { className: 'sw-vc-vrow-sub', title: m.docxName },
                      fmtAt(m.at) + ' · ' + fmtBytes(m.docxBytes) + (m.docxName ? ' · ' + m.docxName : ''),
                    ),
                  )
                }),
              ),
        ),
        // 右双悬浮岛：轻控条浮岛 + 纯净内容浮岛
        h('div', { className: 'sw-vc-rightcol' },
          activeMergeRow == null
            ? h('div', { className: 'sw-split-main-h is-empty' }, winControlsEl)
            : h('div', { className: 'sw-split-main-h' },
              h('div', { className: 'sw-split-main-hl sw-vc-main-hl' },
                h('span', { className: 'sw-vc-main-title', title: activeMergeRow.docxName }, '合稿 v' + String(activeMergeRow.n)),
                h('span', { className: 'sw-vc-main-sub', title: activeMergeRow.docxName },
                  fmtAt(activeMergeRow.at) + ' · ' + String(activeMergeRow.nodeCount) + ' 节 · ' + fmtBytes(activeMergeRow.docxBytes)),
              ),
              h('div', { className: 'sw-split-main-hr' },
                h(UiButton, {
                  size: 'sm',
                  variant: 'soft',
                  disabled: mBusy || activeMergePrev < 1,
                  onClick: () => { if (activeMergePrev >= 1) void compareMerge(activeMergeRow.n, activeMergePrev) },
                }, '对比上一版'),
                h(UiButton, {
                  size: 'sm',
                  variant: 'soft',
                  disabled: mBusy,
                  onClick: () => { void rebuildMerge(activeMergeRow.n) },
                }, '重出 Word'),
                h(UiButton, {
                  size: 'sm',
                  variant: 'danger',
                  disabled: mBusy,
                  onClick: () => { void previewRestore(activeMergeRow.n) },
                }, '整册回退'),
                winControlsEl,
              ),
            ),
          h('div', { className: 'sw-split-body-island' },
            restoreView != null
              ? h('div', { className: 'sw-vc-cmpbox' },
                h('div', { className: 'sw-vc-reader-h' },
                  h('b', null, '整册回退预演：v' + String(restoreView.n)),
                  h('span', { className: 'sw-hint' }, '会写回 ' + String(restoreView.counts.write) + ' 节 · 没变 ' + String(restoreView.counts.unchanged) + ' 节 · 跳过 ' + String(restoreView.counts.skip) + ' 节'),
                  h('span', { className: 'sw-grow' }),
                  h('button', { type: 'button', className: 'sw-mini', onClick: () => setRestoreView(null) }, '取消'),
                ),
                h('div', { className: 'sw-vc-restore' },
                  h('div', { className: 'sw-hint' }, '回退会逐节写回并各生成一个新版本、取消确认；正在生成中的节会跳过。'),
                  ...restoreView.items.filter((x) => x.action !== 'unchanged').slice(0, 120).map((x) => h('div', { className: 'sw-vc-nodechg-row', key: x.id },
                    h('span', { className: 'sw-vc-nodechg-t', title: x.id }, x.title || x.id),
                    h('span', { className: x.action === 'write' ? 'sw-imp-badge sw-imp-changed' : 'sw-imp-badge' }, x.action === 'write' ? '会写回' : '跳过'),
                    x.reason != null ? h('span', { className: 'sw-hint' }, x.reason) : null,
                  )),
                ),
                h('div', { className: 'sw-imp-applybar' },
                  h('span', { className: 'sw-grow' }),
                  h('button', { type: 'button', className: 'sw-mini danger', disabled: mBusy || restoreView.counts.write === 0, onClick: () => { void doRestoreMerge(restoreView.n) } },
                    mBusy ? '回退中…' : '确认回退 ' + String(restoreView.counts.write) + ' 节'),
                ),
              )
              : mBusy && mtext == null
                ? h(UiEmptyState, { title: '正在读取合稿正文…' })
                : mtext == null
                  ? h(UiEmptyState, {
                    title: activeMergeRow == null ? '请在左侧选择一次合稿版本' : '点击左侧合稿版本查看整册正文',
                    description: '支持查阅历史合稿正文、红线对比、按快照重出 Word 或整册回退。',
                  })
                  : h('div', { className: 'sw-vc-reader-b' },
                    h(ArtPreview, { text: mtext.text, dir: props.dir, onPreview: setArtZoom }),
                  ),
          ),
        ),
      )

  const versions = [...(detail?.versions ?? [])].sort((a, b) => b.n - a.n)
  const outcomeOptions = useMemo(() => {
    const seen = new Set<string>()
    const opts: Array<{ value: string; label: string }> = [{ value: 'all', label: '全部来源' }]
    for (const v of detail?.versions ?? []) {
      const code = String(v.outcome ?? '').trim()
      if (code === '' || seen.has(code)) continue
      seen.add(code)
      opts.push({ value: code, label: outcomeText(code) || code })
    }
    return opts
  }, [detail?.versions])
  const filteredVersions = useMemo(
    () => (outcomeFilter === 'all' ? versions : versions.filter((v) => v.outcome === outcomeFilter)),
    [versions, outcomeFilter],
  )
  const selectedRow = versions.find((v) => v.n === selectedVerN) ?? null
  const currentVerN = detail?.current ?? versions[0]?.n ?? 0
  const prevVerN = selectedVerN > 0 ? (versions.find((x) => x.n < selectedVerN)?.n ?? 0) : 0
  const selHeadingNum = selStat == null
    ? ''
    : formatTreeHeadingNum(detailNums?.[selStat.id] ?? treeNums?.[selStat.id], selStat.title)
  const selDisplayTitle = selStat == null
    ? ''
    : (isCoverNode
      ? COVER_VERSION_DISPLAY_LABEL
      : (selHeadingNum !== '' ? selHeadingNum + ' ' + selStat.title : selStat.title))

  const toggleNoteEditor = (row: VersionRow): void => {
    if (noteEditN === row.n) {
      setNoteEditN(null)
      setNoteEditVal('')
    } else {
      setConfirmN(0)
      setRestoreNote('')
      setNoteEditN(row.n)
      setNoteEditVal(row.note ?? '')
    }
  }

  const toggleRestoreConfirm = (row: VersionRow): void => {
    const next = row.n === confirmN ? 0 : row.n
    setNoteEditN(null)
    setNoteEditVal('')
    setConfirmN(next)
    setRestoreNote('')
  }

  const noteEditorBar = selectedRow != null && noteEditN === selectedRow.n
    ? h('div', { className: 'sw-vnote-edit sw-vc-inline-bar' },
      h('input', {
        type: 'text',
        className: 'sw-vnote-edit-in',
        maxLength: 500,
        autoFocus: true,
        disabled: noteEditBusy,
        value: noteEditVal,
        placeholder: '输入该版本的修改原因（留空保存即清空备注，回车保存）…',
        onChange: (e: { target: { value: string } }) => setNoteEditVal(e.target.value),
        onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            void saveVersionNote(selectedRow.n)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            setNoteEditN(null)
            setNoteEditVal('')
          }
        },
      }),
      h('button', {
        type: 'button',
        className: 'sw-mini pri',
        disabled: noteEditBusy,
        onClick: () => { void saveVersionNote(selectedRow.n) },
      }, noteEditBusy ? '保存中…' : '保存'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: noteEditBusy,
        onClick: () => { setNoteEditN(null); setNoteEditVal('') },
      }, '取消'),
    )
    : null

  const restoreConfirmBar = selectedRow != null && confirmN === selectedRow.n
    ? h('div', { className: 'sw-vc-confirm sw-vc-confirm-wrap sw-vc-inline-bar' },
      h('div', { className: 'sw-vconfirm-top' },
        h('span', { className: 'sw-hint' }, isCoverNode
          ? ('回滚到 v' + String(selectedRow.n) + ' = 还原该版封面正文与历史图片 + 新建一版（不改写历史）')
          : ('回滚到 v' + String(selectedRow.n) + ' = 写回旧内容 + 新建一版 + 取消确认')),
        h('span', { className: 'sw-grow' }),
        h('button', { className: 'sw-mini danger', disabled: busy, onClick: () => { void doRestore(selectedRow.n) } }, busy ? '…' : '确定回滚'),
        h('button', { className: 'sw-mini', onClick: () => { setConfirmN(0); setRestoreNote('') } }, '取消'),
      ),
      h('input', {
        type: 'text',
        className: 'sw-vconfirm-note',
        maxLength: 500,
        disabled: busy,
        value: restoreNote,
        placeholder: '修改备注（选填，留空默认：回滚自 v' + String(selectedRow.n) + '）',
        'aria-label': '回滚修改备注',
        onChange: (e: { target: { value: string } }) => setRestoreNote(e.target.value),
        onKeyDown: (e: { key: string; preventDefault(): void }) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void doRestore(selectedRow.n)
          }
        },
      }),
    )
    : null

  const mobileNodeDetailPane = isCompactMobile && mobilePane === 'detail'
    ? (() => {
      const displayReadingText = reading == null ? '' : (isFormNode ? localizeInfoList(reading.text, formLabels) : reading.text)
      const sp = displayReadingText === '' ? null : splitPendingTips(displayReadingText)
      const unarchivedRels = reading == null ? [] : findUnarchivedImageRels(reading.text, selectedVerN, currentVerN, versions)
      const mobSubMeta = selectedRow != null
        ? fmtAt(selectedRow.at)
          + (outcomeText(selectedRow.outcome) !== '' ? ' · ' + outcomeText(selectedRow.outcome) : '')
          + (selectedRow.n === (detail?.current ?? -1) ? ' · 当前' : '')
          + (selectedRow.n === (detail?.confirmed ?? -1) ? ' · 已确认' : '')
        : ''
      return h('div', { className: 'sw-vc-reader-pane' },
        h('div', { className: 'sw-mob-backbar sw-vc-mob-backbar' },
          h('button', {
            type: 'button',
            className: 'sw-mob-backbtn',
            onClick: () => setMobilePane('list'),
          }, '‹ 返回列表'),
          h('div', { className: 'sw-hdr-titlewrap sw-vc-mob-tw' },
            h('span', { className: 'sw-mob-backtitle', title: selDisplayTitle }, selDisplayTitle !== '' ? selDisplayTitle : '节点版本'),
            mobSubMeta !== '' ? h('div', { className: 'sw-hdr-submeta' }, mobSubMeta) : null,
          ),
        ),
        versions.length > 0
          ? h(HScrollBar, { className: 'sw-vc-mobbar', size: 'sub', fadeBg: 'var(--sw-modal-side, #f8fafc)', 'aria-label': '版本选择与操作条' },
            h(UiSelectMenu, {
              className: 'sw-vc-selbtn',
              ariaLabel: '选择节点版本',
              value: String(selectedVerN),
              menuMinWidth: 136,
              options: versions.map((v) => ({
                value: String(v.n),
                label: 'v' + String(v.n)
                  + (v.n === (detail?.current ?? -1) ? ' (当前)' : '')
                  + (v.n === (detail?.confirmed ?? -1) ? ' (已确认)' : ''),
              })),
              onChange: (val: string) => {
                const nextN = Number(val)
                if (nextN > 0) void selectVersion(nextN)
              },
            }),
            isCoverNode
              ? h(UiSegmented<CoverVersionPreviewMode>, {
                size: 'sm',
                role: 'group',
                ariaLabel: '封面变量预览模式',
                value: coverRenderMode,
                options: [
                  { value: 'values', label: '实值预览' },
                  { value: 'placeholder', label: '占位符' },
                ],
                onChange: setCoverRenderMode,
              })
              : null,
            isCoverNode
              ? h(CoverWarningsButton, { warnings: coverWarnings })
              : null,
            selectedRow != null
              ? h(UiButton, {
                variant: 'soft',
                size: 'sm',
                disabled: noteEditBusy,
                onClick: () => toggleNoteEditor(selectedRow),
              }, selectedRow.note != null && selectedRow.note !== '' ? '改备注' : '加备注')
              : null,
            selectedRow != null && selectedRow.n !== currentVerN
              ? h(UiButton, {
                variant: 'soft',
                size: 'sm',
                disabled: busy,
                onClick: () => toggleRestoreConfirm(selectedRow),
              }, '回滚到此版')
              : null,
            detail?.isFile === true
              ? h(UiButton, {
                variant: 'primary',
                size: 'sm',
                disabled: openingVer != null || selectedVerN <= 0,
                onClick: () => { if (selectedVerN > 0) void openVersionFile(selectedVerN) },
              }, openingVer === selectedVerN ? '打开中…' : '打开文件')
              : null,
            (!isNonPreviewFile && prevVerN > 0)
              ? h(UiButton, {
                key: 'cmp',
                variant: 'soft',
                size: 'sm',
                disabled: cmpBusy,
                onClick: () => { void runCompare({ a: prevVerN, b: selectedVerN }) },
              }, cmpBusy ? '对比中…' : '对比上一版')
              : null,
          )
          : null,
        err === '' ? null : h('div', { className: 'sw-warn', style: { margin: '6px 10px 0' } }, err),
        detailErr !== '' ? h('div', { className: 'sw-warn', style: { margin: '6px 10px 0' } }, detailErr) : null,
        cmpErr === '' ? null : h('div', { className: 'sw-warn', style: { margin: '6px 10px 0' } }, cmpErr),
        selectedRow != null && selectedRow.note != null && selectedRow.note !== '' && noteEditN !== selectedRow.n
          ? h('div', { className: 'sw-vnote-bar', style: { margin: '6px 10px 0' } }, selectedRow.note)
          : null,
        noteEditorBar,
        restoreConfirmBar,
        selStat == null
          ? h('div', { className: 'sw-vc-empty' }, '未选择节点')
          : selStat.hasOutput === false
            ? h('div', { className: 'sw-vc-empty' }, '这个节点没有产物路径（output），不会有版本。')
            : versions.length === 0
              ? h('div', { className: 'sw-vc-empty' }, isCoverNode
                ? '还没有封面历史版本。保存封面编辑或切换应用封面模板后会自动归档。'
                : '还没有版本。生成成功、表单提交、人工保存产物或回滚后才会出现在这里。')
              : isCoverNode && selectedRow != null
                ? h(VersionCoverPreviewPanel, {
                  dir: props.dir,
                  selectedRow,
                  isCurrent: selectedRow.n === currentVerN,
                  busy,
                  compact: true,
                  hideHeader: true,
                  hideRestoreInHeader: true,
                  renderMode: coverRenderMode,
                  onRenderModeChange: setCoverRenderMode,
                  onWarningsChange: setCoverWarnings,
                })
                : detail?.isFile === true
                ? (isPreviewableImageOutput(detail.output)
                  ? h(VersionSvgPreview, {
                    dir: props.dir,
                    unitId: sel,
                    output: String(detail.output ?? ''),
                    selectedN: selectedVerN,
                    versions,
                    onZoom: setArtZoom,
                    compact: true,
                  })
                  : h('div', { className: 'sw-vc-empty' }, '该节点为文件类产物（' + String(detail.output ?? '') + '），点击上方「打开文件」用系统程序打开 v' + String(selectedVerN) + ' 副本。'))
                : readLoading
                  ? h('div', { className: 'sw-vc-empty' }, '正在读取 v' + String(selectedVerN) + ' 正文…')
                  : reading == null
                    ? h('div', { className: 'sw-vc-empty' }, '未读取到版本正文')
                    : reading.text === ''
                      ? h('div', { className: 'sw-vc-empty' }, '（这一版是空内容）')
                      : h('div', { className: 'sw-vc-reader-b' },
                        unarchivedRels.length > 0
                          ? h(AlertBanner, { tone: 'info' },
                            '提示：v' + String(selectedVerN) + ' 归档于插图快照生效前，未能保留当时的旧图，下方插图当前显示为磁盘最新图；此后新生成或重生成的版本将自动独立保存每版插图。',
                          )
                          : null,
                        sp != null && sp.tips.length > 0
                          ? h(AlertBanner, {
                            tone: 'warning',
                            title: '【待确认】提示（共 ' + String(sp.tips.length) + ' 条，不进合稿正文）',
                          },
                            sp.tips.map((t, ti) => h('div', { key: 'vctm-' + String(ti), style: { fontSize: '12.5px', lineHeight: 1.55 } }, '• ' + t)),
                          )
                          : null,
                        sp != null && sp.body.trim() !== ''
                          ? h(ArtPreview, {
                            text: sp.body,
                            dir: props.dir,
                            onPreview: setArtZoom,
                            resolveImageSrc: createVersionImageResolver(
                              props.dir, sel, selectedVerN, versions, (rel) => contentMediaUrl(props.dir, rel),
                            ),
                          })
                          : h('div', { className: 'sw-dim' }, '（这一版仅包含上方【待确认】提示，无正文内容）'),
                      ),
      )
    })()
    : null

  const filtering = q.trim() !== '' || batchFilterActive
  const foldTreeNodes = useMemo<ModTreeFoldNode[]>(() => {
    const convert = (list: VcTreeMod[]): ModTreeFoldNode[] => {
      const out: ModTreeFoldNode[] = []
      for (const m of list) {
        const isMergedSingle = m.children.length === 0 && m.leaves.length === 1 && m.leaves[0].title.trim() === m.title.trim()
        if (isMergedSingle) continue
        out.push({ id: m.id, children: convert(m.children) })
      }
      return out
    }
    return convert(filteredTree)
  }, [filteredTree])
  const treeFoldState = useMemo(() => computeModTreeFoldState(foldTreeNodes, collapsed), [foldTreeNodes, collapsed])
  const treeFoldLabels = useMemo(() => getModTreeFoldLabels(treeFoldState), [treeFoldState])
  const handleTreeExpandStep = (): void => {
    if (filtering) return
    setCollapsed((prev) => stepExpandModTree(foldTreeNodes, prev))
  }
  const handleTreeCollapseStep = (): void => {
    if (filtering) return
    setCollapsed((prev) => stepCollapseModTree(foldTreeNodes, prev))
  }

  const handleBatchNodeSelect = (targetId: string): void => {
    if (onlyBatchChanged) {
      const bRec = batchFilterMap.get(targetId)
      if (bRec != null) {
        if (targetId !== sel) {
          setPendingAutoCompare({
            nodeId: targetId,
            fromVersion: bRec.fromVersion,
            toVersion: bRec.toVersion,
          })
        } else if (detail != null && (detail.id == null || detail.id === targetId) && !isNonPreviewFile) {
          const resolved = resolveInitialComparePair({
            versionNumbers: (detail.versions ?? []).map((v) => v.n),
            currentVersion: detail.current,
            fromVersion: bRec.fromVersion,
            toVersion: bRec.toVersion,
          })
          if (resolved != null) {
            const upgradeNotice = resolved.upgradedFromAiVersion != null
              ? { aiVer: resolved.upgradedFromAiVersion, latestVer: resolved.right }
              : null
            void runCompare({ a: resolved.left, b: resolved.right }, upgradeNotice)
          }
        }
      }
    }
    setSel(targetId)
    if (isCompactMobile) setMobilePane('detail')
  }

  const renderLeafRow = (n: NodeStat, level: number, mergedModId?: string): unknown => {
    const isCoverItem = n.id === COVER_VERSION_UNIT_ID || n.isCover === true
    const displayTitle = isCoverItem ? COVER_VERSION_DISPLAY_LABEL : n.title
    const rawNum = isCoverItem
      ? undefined
      : (mergedModId != null
        ? (treeNums?.[mergedModId] ?? treeNums?.[n.id] ?? detailNums?.[n.id])
        : (treeNums?.[n.id] ?? detailNums?.[n.id]))
    const num = isCoverItem ? '' : formatTreeHeadingNum(rawNum, displayTitle, level === 0)
    const isRootLeaf = hasTree && level === 0 && mergedModId != null
    const verCls = n.count >= 2 ? ' is-multi' : (n.count === 1 ? ' is-single' : ' is-empty')
    const verTxt = n.count > 0 ? 'v' + String(n.current) : '—'
    const padLeft = hasTree
      ? 'calc(6px + var(--sw-tree-indent, 16px) * ' + String(level) + ')'
      : '8px'
    return h('div', {
      key: n.id,
      className: 'sw-vc-leaf' + (isCoverItem ? ' sw-vc-leaf-cover' : '') + (n.id === sel ? ' on' : '') + (isRootLeaf ? ' is-root' : ''),
      style: { paddingLeft: padLeft },
      onClick: () => handleBatchNodeSelect(n.id),
      title: (num !== '' ? num + ' ' : '') + displayTitle
        + (n.count > 0 ? ' · 共 ' + String(n.count) + ' 版 · ' + fmtAt(n.lastAt) : ' · 暂无版本'),
    },
      hasTree ? h('span', { className: 'sw-vc-caret sw-caret-empty', 'aria-hidden': 'true' }) : null,
      h('span', { className: 'sw-vc-leaf-t' },
        num !== '' ? h('span', { className: 'sw-hnum sw-vc-hnum' }, num) : null,
        displayTitle,
      ),
      h('span', { className: 'sw-vc-leaf-ver' + verCls }, verTxt),
    )
  }

  const renderTreeMod = (m: VcTreeMod, level: number): unknown => {
    // 同名独子章自动合并展示（与工作台大纲口径一致）
    if (m.children.length === 0 && m.leaves.length === 1 && m.leaves[0].title.trim() === m.title.trim()) {
      return renderLeafRow(m.leaves[0], level, m.id)
    }
    const isCollapsed = !filtering && collapsed[m.id] === true
    const pre = isPreludeHeadingItem(m)
    const mNum = pre ? '' : formatTreeHeadingNum(treeNums?.[m.id], m.title, level === 0)
    return h('div', { key: 'mod:' + m.id, className: 'sw-vc-tmod' },
      h('div', {
        className: 'sw-vc-chap' + (level === 0 ? ' is-root' : '') + (pre ? ' pre' : ''),
        style: { paddingLeft: 'calc(6px + var(--sw-tree-indent, 16px) * ' + String(level) + ')' },
        title: (mNum !== '' ? mNum + ' ' : '') + m.title,
        onClick: () => {
          if (filtering) return
          setCollapsed((prev) => ({ ...prev, [m.id]: !(prev[m.id] === true) }))
        },
      },
        h('span', { className: 'sw-vc-caret' }, isCollapsed ? '▸' : '▾'),
        h('span', { className: 'sw-vc-chap-t' },
          mNum !== '' ? h('span', { className: 'sw-hnum sw-vc-hnum' }, mNum) : null,
          m.title,
        ),
        pre ? h('span', { className: 'sw-mod-pre-tag' }, '前置') : null,
      ),
      isCollapsed
        ? null
        : h('div', { className: 'sw-vc-tkids' },
          ...orderedModChildren(m.leaves, m.children).map((entry) =>
            entry.kind === 'node'
              ? renderLeafRow(entry.item, level + 1)
              : renderTreeMod(entry.item, level + 1),
          ),
        ),
    )
  }

  const noteToolbarBtn = selectedRow != null
    ? h('button', {
      type: 'button',
      className: 'sw-mini',
      disabled: noteEditBusy,
      title: selectedRow.note != null && selectedRow.note !== '' ? '修改该版本的修改备注' : '为该版本增加备注',
      onClick: () => toggleNoteEditor(selectedRow),
    }, selectedRow.note != null && selectedRow.note !== '' ? '改备注' : '加备注')
    : null

  const nodeTab = h('div', { className: 'sw-vc-body sw-vc-three' + (isCompactMobile ? ' sw-mob-single' : '') },
    // 左独立悬浮岛：可折叠章节目录树（缺省 mods 时回退清爽单行列表；手机端 detail 态隐藏）
    !isCompactMobile || mobilePane === 'list'
      ? h('div', { className: 'sw-vc-side' },
        !isCompactMobile
          ? h('div', { className: 'sw-split-side-h' },
            h('div', { className: 'sw-split-side-hl' },
              h('span', { className: 'sw-split-side-t' }, '版本管理'),
            ),
            h('div', { className: 'sw-split-side-acts' }, desktopTabSeg),
          )
          : null,
        h('div', { className: 'sw-vc-side-top' },
          h(SplitModalSearchInput, {
            value: q,
            onChange: setQ,
            placeholder: '搜章节或备注…',
            ariaLabel: '搜索章节或备注',
            inputClassName: 'sw-vc-search',
          }),
          batchFilterUnits.length >= 2
            ? h('div', { className: 'sw-vc-batch-bar' },
              h('span', { className: 'sw-vc-batch-label' },
                onlyBatchChanged
                  ? '本次修改（' + String(batchFilterUnits.length) + ' 节）'
                  : '全部章节（本次改 ' + String(batchFilterUnits.length) + ' 节）',
              ),
              h('button', {
                type: 'button',
                className: 'sw-mini' + (onlyBatchChanged ? '' : ' pri'),
                onClick: () => setOnlyBatchChanged((v) => !v),
              }, onlyBatchChanged ? '显示全部' : '仅看本次修改'),
            )
            : null,
          h('div', { className: 'sw-vc-filters' },
            h(UiSegmented<'all' | 'multi'>, {
              size: 'sm',
              role: 'group',
              ariaLabel: '筛选节点',
              value: only,
              options: [
                { value: 'all', label: '全部' },
                { value: 'multi', label: '有多版' },
              ],
              onChange: setOnly,
            }),
            hasTree
              ? h('div', { className: 'sw-vc-fold-acts', role: 'group', 'aria-label': '目录逐级展开与收起' },
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: filtering || !treeFoldState.hasAnyCollapsed,
                  title: filtering ? '搜索时自动展开命中章节' : treeFoldLabels.expandTitle,
                  onClick: handleTreeExpandStep,
                }, '展开'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: filtering || !treeFoldState.hasExpandedL1Plus,
                  title: filtering ? '搜索时自动展开命中章节' : treeFoldLabels.collapseTitle,
                  onClick: handleTreeCollapseStep,
                }, '收起'),
              )
              : null,
          ),
        ),
        loading
          ? h(UiEmptyState, { compact: true, title: '读取中…' })
          : ovErr !== ''
            ? h('div', { className: 'sw-vc-empty sw-err' },
              h('div', null, ovErr),
              h('button', {
                type: 'button',
                className: 'sw-mini pri',
                style: { marginTop: '8px' },
                onClick: () => { void loadOv() },
              }, '重新加载'),
            )
            : (hasTree ? (filteredTree.length === 0 && coverShown == null) : shown.length === 0)
              ? h(UiEmptyState, { compact: true, title: nodes.length === 0 ? '这个项目还没有节点' : '没有匹配的章节' })
              : h('div', { className: 'sw-vc-list' },
                hasTree
                  ? [
                    coverShown != null
                      ? h('div', {
                        key: COVER_VERSION_UNIT_ID,
                        className: 'sw-vc-leaf sw-vc-leaf-cover' + (sel === COVER_VERSION_UNIT_ID ? ' on' : ''),
                        onClick: () => handleBatchNodeSelect(COVER_VERSION_UNIT_ID),
                        title: COVER_VERSION_DISPLAY_LABEL + (coverShown.count > 0 ? ' · 共 ' + String(coverShown.count) + ' 版 · ' + fmtAt(coverShown.lastAt) : ' · 暂无版本'),
                      },
                        h('span', { className: 'sw-vc-caret sw-caret-empty', 'aria-hidden': 'true' }),
                        h('span', { className: 'sw-vc-leaf-t' }, COVER_VERSION_DISPLAY_LABEL),
                        h('span', {
                          className: 'sw-vc-leaf-ver' + (coverShown.count >= 2 ? ' is-multi' : (coverShown.count === 1 ? ' is-single' : ' is-empty')),
                        }, coverShown.count > 0 ? 'v' + String(coverShown.current) : '—'),
                      )
                      : null,
                    ...filteredTree.map((m) => renderTreeMod(m, 0)),
                  ]
                  : shown.map((n) => renderLeafRow(n, 0)),
              ),
      )
      : null,
    // 手机端 detail 态：顶部返回条 + HScrollBar 版本操作条 + 全高正文阅读区
    mobileNodeDetailPane,
    // 中独立悬浮岛（桌面/平板）：当前节点来源筛选 + 版本时间线卡片链
    !isCompactMobile
      ? h('div', { className: 'sw-vc-mid' },
        selStat == null
          ? h(UiEmptyState, { compact: true, title: nodes.length === 0 ? '没有可看的节点' : '左边选一个章节看版本' })
          : h('div', { className: 'sw-vc-main-in' },
            h('div', { className: 'sw-vc-hero sw-vc-mid-h' },
              h('div', { className: 'sw-vc-hero-t', title: selDisplayTitle }, selDisplayTitle),
              outcomeOptions.length > 2
                ? h(UiSelectMenu, {
                  className: 'sw-vc-selbtn',
                  ariaLabel: '按版本来源筛选',
                  value: outcomeFilter,
                  menuMinWidth: 112,
                  options: outcomeOptions,
                  onChange: setOutcomeFilter,
                })
                : null,
              h(InfoHelpButton, {
                compact: true,
                title: '节点版本统计',
                items: [
                  selStat.count > 0
                    ? { label: '版本统计', value: '共 ' + String(selStat.count) + ' 版 · 总计 ' + fmtBytes(selStat.bytes) }
                    : { label: '版本统计', value: '暂无版本' },
                  '点选下方版本卡片即可在右侧渲染正文；存在 2 个及以上版本时可对比任意两版差异。',
                ],
              }),
            ),
            err === '' ? null : h('div', { className: 'sw-warn', style: { margin: '6px 12px 0' } }, err),
            detailErr !== ''
              ? h('div', { className: 'sw-warn', style: { margin: '6px 12px 0' } }, detailErr)
              : selStat.hasOutput === false
                ? h(UiEmptyState, { compact: true, title: '这个节点没有产物路径（output），不会有版本。' })
                : versions.length === 0
                  ? h(UiEmptyState, {
                    compact: true,
                    title: isCoverNode ? '还没有封面历史版本' : '还没有版本',
                    description: isCoverNode
                      ? '保存封面编辑或切换应用封面模板后会自动归档。'
                      : '生成成功、表单提交、人工保存产物或回滚后才会出现在这里。',
                  })
                  : isNonPreviewFile
                    ? h(HScrollBar, { className: 'sw-vc-toolbar', innerClassName: 'sw-vc-cmp', size: 'sub', fadeBg: 'var(--sw-pane-main)' },
                      h('span', { className: 'sw-hint' }, '文件类节点不支持正文对比'),
                      noteToolbarBtn,
                    )
                    : versions.length >= 2
                      ? h(HScrollBar, { className: 'sw-vc-toolbar', innerClassName: 'sw-vc-cmp', size: 'sub', fadeBg: 'var(--sw-pane-main)' },
                        h(UiSelectMenu, {
                          className: 'sw-vc-selbtn sw-vc-ver-sel',
                          ariaLabel: '基准版本',
                          value: String(cmpA),
                          menuMinWidth: 112,
                          options: versions.map((v) => ({
                            value: String(v.n),
                            label: 'v' + String(v.n),
                            badge: v.n === (detail?.current ?? -1)
                              ? '当前'
                              : (v.n === (detail?.confirmed ?? -1) ? '已确认' : undefined),
                          })),
                          onChange: (val: string) => { setCmpA(Number(val)); setCmpUpgradeNotice(null) },
                        }),
                        h('span', { className: 'sw-hint' }, '⇄'),
                        h(UiSelectMenu, {
                          className: 'sw-vc-selbtn sw-vc-ver-sel',
                          ariaLabel: '对比版本',
                          value: String(cmpB),
                          menuMinWidth: 112,
                          options: versions.map((v) => ({
                            value: String(v.n),
                            label: 'v' + String(v.n),
                            badge: v.n === (detail?.current ?? -1)
                              ? '当前'
                              : (v.n === (detail?.confirmed ?? -1) ? '已确认' : undefined),
                          })),
                          onChange: (val: string) => { setCmpB(Number(val)); setCmpUpgradeNotice(null) },
                        }),
                        h('button', { type: 'button', className: 'sw-mini pri', disabled: cmpBusy, onClick: () => { void runCompare() } }, cmpBusy ? '对比中…' : '对比'),
                        noteToolbarBtn,
                        cmpErr === '' ? null : h('span', { className: 'sw-warn' }, cmpErr),
                      )
                      : selectedRow != null
                        ? h(HScrollBar, { className: 'sw-vc-toolbar', innerClassName: 'sw-vc-cmp', size: 'sub', fadeBg: 'var(--sw-pane-main)' }, noteToolbarBtn)
                        : null,
            versions.length === 0
              ? null
              : filteredVersions.length === 0
                ? h(UiEmptyState, { compact: true, title: '该来源下暂无版本' })
                : h('div', { className: 'sw-vc-vlist' },
                  filteredVersions.map((v) => {
                    const rowPrevN = versions.find((x) => x.n < v.n)?.n ?? 0
                    const menuOpen = verRowMenuN === v.n
                    return h('div', {
                      key: v.n,
                      role: 'button',
                      tabIndex: 0,
                      className: 'sw-vc-vrow' + (selectedVerN === v.n ? ' on' : ''),
                      onClick: () => { void selectVersion(v.n) },
                      onKeyDown: (e: { key: string; preventDefault(): void }) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          void selectVersion(v.n)
                        }
                      },
                    },
                      h('div', { className: 'sw-vc-vrow-top' },
                        h('span', { className: 'sw-vc-vn' }, 'v' + String(v.n)),
                        outcomeText(v.outcome) !== '' ? h('span', { className: 'sw-vc-vkind' }, outcomeText(v.outcome)) : null,
                        h('span', { className: 'sw-vc-vbadges' },
                          v.n === (detail?.current ?? -1) ? h('span', { className: 'sw-badge sw-badge-cur' }, '当前') : null,
                          v.n === (detail?.confirmed ?? -1) ? h('span', { className: 'sw-badge sw-badge-ok' }, '已确认') : null,
                        ),
                        h('span', { className: 'sw-vc-vrow-acts' },
                          h(SplitRowMoreMenu, {
                            open: menuOpen,
                            ariaLabel: 'v' + String(v.n) + ' 更多操作',
                            onToggle: () => setVerRowMenuN((cur) => (cur === v.n ? null : v.n)),
                            onClose: () => setVerRowMenuN((cur) => (cur === v.n ? null : cur)),
                          },
                            h('button', {
                              type: 'button',
                              className: 'sw-split-more-item',
                              disabled: noteEditBusy,
                              onClick: () => {
                                setVerRowMenuN(null)
                                if (selectedVerN !== v.n) void selectVersion(v.n)
                                toggleNoteEditor(v)
                              },
                            }, v.note != null && v.note !== '' ? '修改版本备注' : '添加版本备注'),
                            !isNonPreviewFile && (rowPrevN > 0 || (v.n !== currentVerN && currentVerN > 0))
                              ? h('button', {
                                type: 'button',
                                className: 'sw-split-more-item',
                                disabled: cmpBusy,
                                onClick: () => {
                                  setVerRowMenuN(null)
                                  if (rowPrevN > 0) void runCompare({ a: rowPrevN, b: v.n })
                                  else void runCompare({ a: v.n, b: currentVerN })
                                },
                              }, rowPrevN > 0 ? '与上一版对比' : '与当前版对比')
                              : null,
                            detail?.isFile === true
                              ? h('button', {
                                type: 'button',
                                className: 'sw-split-more-item',
                                disabled: openingVer != null,
                                onClick: () => {
                                  setVerRowMenuN(null)
                                  void openVersionFile(v.n)
                                },
                              }, '用系统程序打开')
                              : null,
                            v.n !== currentVerN
                              ? h('div', { className: 'sw-split-more-sep' })
                              : null,
                            v.n !== currentVerN
                              ? h('button', {
                                type: 'button',
                                className: 'sw-split-more-item danger',
                                disabled: busy,
                                onClick: () => {
                                  setVerRowMenuN(null)
                                  if (selectedVerN !== v.n) void selectVersion(v.n)
                                  toggleRestoreConfirm(v)
                                },
                              }, '恢复此版本')
                              : null,
                          ),
                        ),
                      ),
                      h('div', { className: 'sw-vc-vrow-sub' },
                        fmtAt(v.at)
                        + (isCoverNode && v.coverName ? ' · ' + v.coverName : '')
                        + (isCoverNode && v.assetCount != null ? ' · ' + (v.assetCount > 0 ? String(v.assetCount) + ' 张图' : '纯文字') : '')
                        + ' · ' + fmtBytes(v.bytes),
                      ),
                      v.note != null && v.note !== ''
                        ? h('div', { className: 'sw-vnote-bar' }, v.note)
                        : null,
                    )
                  }),
                ),
          ),
      )
      : null,
    // 右双悬浮岛（桌面/平板）：上方轻控条浮岛（空态不隐身）+ 下方纯净内容浮岛
    !isCompactMobile
      ? (() => {
        const rightIsEmpty = selStat == null || versions.length === 0 || selectedRow == null
        const rightTitle = selectedRow == null
          ? ''
          : 'v' + String(selectedRow.n)
            + (isCoverNode
              ? ' · ' + ((selectedRow.coverName ?? '').trim() || COVER_VERSION_DISPLAY_LABEL)
              : (detail?.isFile === true ? ' · 文件快照' : (isFormNode ? ' · 表单快照' : ' · 正文')))
        const rightSub = selectedRow == null
          ? ''
          : fmtAt(selectedRow.at)
            + (outcomeText(selectedRow.outcome) !== '' ? ' · ' + outcomeText(selectedRow.outcome) : '')
            + ' · ' + fmtBytes(selectedRow.bytes)
        return h('div', { className: 'sw-vc-rightcol' },
          rightIsEmpty
            ? h('div', { className: 'sw-split-main-h is-empty' }, winControlsEl)
            : h('div', { className: 'sw-split-main-h' },
              h('div', { className: 'sw-split-main-hl sw-vc-main-hl' },
                h('span', { className: 'sw-vc-main-title', title: rightTitle }, rightTitle),
                selectedRow.n === currentVerN ? h(UiBadge, { tone: 'blue', size: 'xs' }, '当前') : null,
                selectedRow.n === (detail?.confirmed ?? -1) ? h(UiBadge, { tone: 'green', size: 'xs' }, '已确认') : null,
                isCoverNode && coverWarnings.length > 0 ? h(CoverWarningsButton, { warnings: coverWarnings }) : null,
                rightSub !== '' ? h('span', { className: 'sw-vc-main-sub', title: rightSub }, rightSub) : null,
              ),
              h('div', { className: 'sw-split-main-hr' },
                isCoverNode
                  ? h(UiSegmented<CoverVersionPreviewMode>, {
                    size: 'sm',
                    role: 'group',
                    ariaLabel: '封面变量预览模式',
                    value: coverRenderMode,
                    options: [
                      { value: 'values', label: '实值预览' },
                      { value: 'placeholder', label: '占位符' },
                    ],
                    onChange: setCoverRenderMode,
                  })
                  : null,
                !isNonPreviewFile && versions.length >= 2
                  ? h(UiButton, {
                    size: 'sm',
                    variant: 'soft',
                    disabled: cmpBusy,
                    onClick: () => {
                      if (prevVerN > 0) void runCompare({ a: prevVerN, b: selectedRow.n })
                      else void runCompare()
                    },
                  }, cmpBusy ? '对比中…' : '对比版本')
                  : null,
                detail?.isFile === true
                  ? h(UiButton, {
                    size: 'sm',
                    variant: 'primary',
                    disabled: openingVer != null,
                    onClick: () => { void openVersionFile(selectedRow.n) },
                  }, openingVer === selectedRow.n ? '打开中…' : '打开文件')
                  : null,
                selectedRow.n !== currentVerN
                  ? h(UiButton, {
                    size: 'sm',
                    variant: detail?.isFile === true ? 'soft' : 'primary',
                    disabled: busy,
                    title: '恢复到 v' + String(selectedRow.n) + '（生成新版本）',
                    onClick: () => toggleRestoreConfirm(selectedRow),
                  }, '恢复此版本')
                  : null,
                winControlsEl,
              ),
            ),
          h('div', { className: 'sw-split-body-island' },
            h('div', { className: 'sw-vc-reader-pane' },
              rightIsEmpty
                ? h(UiEmptyState, {
                  title: selStat == null
                    ? '请在左侧选择章节'
                    : (isCoverNode ? '点选中间任意版本预览' + COVER_VERSION_DISPLAY_LABEL : '点选中间任意版本预览正文'),
                  description: selStat != null && versions.length === 0
                    ? '当前节点暂无历史版本，保存或生成后将自动归档。'
                    : undefined,
                })
                : isCoverNode
                  ? h(VersionCoverPreviewPanel, {
                    dir: props.dir,
                    selectedRow,
                    isCurrent: selectedRow.n === currentVerN,
                    busy,
                    hideHeader: true,
                    hideRestoreInHeader: true,
                    renderMode: coverRenderMode,
                    onRenderModeChange: setCoverRenderMode,
                    onWarningsChange: setCoverWarnings,
                    onToggleRestore: () => toggleRestoreConfirm(selectedRow),
                    noteEditorBar,
                    restoreConfirmBar,
                  })
                  : detail?.isFile === true
                    ? h('div', { className: 'sw-vc-reader-in' },
                      noteEditorBar,
                      restoreConfirmBar,
                      isPreviewableImageOutput(detail.output)
                        ? h(VersionSvgPreview, {
                          dir: props.dir,
                          unitId: sel,
                          output: String(detail.output ?? ''),
                          selectedN: selectedVerN,
                          versions,
                          onZoom: setArtZoom,
                        })
                        : h(UiEmptyState, {
                          title: '该节点为文件类产物（' + String(detail.output ?? '') + '）',
                          description: '点击右上角「打开文件」使用系统默认程序打开 v' + String(selectedVerN) + ' 的只读副本。',
                        }),
                    )
                    : (() => {
                      const displayReadingText = reading == null ? '' : (isFormNode ? localizeInfoList(reading.text, formLabels) : reading.text)
                      const sp = displayReadingText === '' ? null : splitPendingTips(displayReadingText)
                      const unarchivedRels = reading == null ? [] : findUnarchivedImageRels(reading.text, selectedVerN, currentVerN, versions)
                      return h('div', { className: 'sw-vc-reader-in' },
                        noteEditorBar,
                        restoreConfirmBar,
                        readLoading
                          ? h(UiEmptyState, { title: '正在读取 v' + String(selectedVerN) + ' 正文…' })
                          : reading == null
                            ? h(UiEmptyState, { title: '点选中间任意版本查看正文' })
                            : reading.text === ''
                              ? h(UiEmptyState, { title: '（这一版是空内容）' })
                              : h('div', { className: 'sw-vc-reader-b' },
                                unarchivedRels.length > 0
                                  ? h(AlertBanner, { tone: 'info' },
                                    '提示：v' + String(selectedVerN) + ' 归档于插图快照生效前，未能保留当时的旧图，下方插图当前显示为磁盘最新图；此后新生成或重生成的版本将自动独立保存每版插图。',
                                  )
                                  : null,
                                sp != null && sp.tips.length > 0
                                  ? h(AlertBanner, {
                                    tone: 'warning',
                                    title: '【待确认】提示（共 ' + String(sp.tips.length) + ' 条，不进合稿正文）',
                                  },
                                    sp.tips.map((t, ti) => h('div', { key: 'vct-' + String(ti), style: { fontSize: '12.5px', lineHeight: 1.55 } }, '• ' + t)),
                                  )
                                  : null,
                                sp != null && sp.body.trim() !== ''
                                  ? h(ArtPreview, {
                                    text: sp.body,
                                    dir: props.dir,
                                    onPreview: setArtZoom,
                                    resolveImageSrc: createVersionImageResolver(
                                      props.dir, sel, selectedVerN, versions, (rel) => contentMediaUrl(props.dir, rel),
                                    ),
                                  })
                                  : h('div', { className: 'sw-dim' }, '（这一版仅包含上方【待确认】提示，无正文内容）'),
                              ),
                      )
                    })(),
            ),
          ),
        )
      })()
      : null,
  )

  /** 直达对比顶栏快捷出口按钮（仅直达模式显示，平时从版本管理内部打开对比时不显示） */
  const directOpenVersionsBtn = directCompareMode
    ? h(UiButton, {
      variant: 'soft',
      size: 'sm',
      title: '切入完整版本管理查看全部历史版本',
      onClick: openFullVersionsFromCompare,
    }, '版本管理')
    : undefined

  /** 节点/封面版本统一对比宽弹窗：正文/Word 修订 + 封面双版仿真对照 + 独立 SVG/图片共用 sw-sheet-cmp */
  const cmpPortalEl = cmpOpen && (isCoverNode || isPreviewImageFile || cmpText != null)
    ? (() => {
      const cmpVersionOptions = buildCompareVersionOptions(detail?.versions ?? [], detail?.current, detail?.confirmed)
      const cmpUpgradeNoticeText = cmpUpgradeNotice != null
        ? '助手当时修订为 v' + String(cmpUpgradeNotice.aiVer)
          + '，之后已更新至 v' + String(cmpUpgradeNotice.latestVer)
          + '，当前对比 v' + String(cmpUpgradeNotice.aiVer)
          + ' → v' + String(cmpUpgradeNotice.latestVer) + '（最新）'
        : undefined
      const handleCmpLeft = (nextA: number): void => {
        const next = resolveCompareVersionChange(cmpA, cmpB, { kind: 'left', n: nextA })
        setCmpUpgradeNotice(null)
        void runCompare({ a: next.left, b: next.right })
      }
      const handleCmpRight = (nextB: number): void => {
        const next = resolveCompareVersionChange(cmpA, cmpB, { kind: 'right', n: nextB })
        setCmpUpgradeNotice(null)
        void runCompare({ a: next.left, b: next.right })
      }
      const handleCmpSwap = (): void => {
        const next = resolveCompareVersionChange(cmpA, cmpB, { kind: 'swap' })
        setCmpUpgradeNotice(null)
        void runCompare({ a: next.left, b: next.right })
      }
      const cmpOverlayEl = h('div', {
        key: 'vc-cmp',
        className: 'sw-sheetwrap sw-vc-cmp-wrap' + (!isCompactMobile && cmpFullscreen ? ' is-fullscreen' : ''),
        onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
          maskDown.current = e.target === e.currentTarget
        },
        onClick: (e: { target: unknown; currentTarget: unknown }) => {
          const hit = maskDown.current && e.target === e.currentTarget
          maskDown.current = false
          if (hit) requestCloseCmp()
        },
      },
        h('div', {
          className: 'sw-sheet wide sw-sheet-cmp' + (!isCompactMobile && cmpFullscreen ? ' is-fullscreen' : ''),
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': 'v' + String(cmpA) + ' → v' + String(cmpB) + ' 版本对比',
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('div', { className: 'sw-sheet-b' },
            h('div', { className: 'sw-cmp-body' },
              isCoverNode
                ? h(VersionCoverComparePanel, {
                  dir: props.dir,
                  leftVersion: cmpA,
                  rightVersion: cmpB,
                  versions,
                  versionOptions: cmpVersionOptions,
                  onChangeLeft: handleCmpLeft,
                  onChangeRight: handleCmpRight,
                  onSwap: handleCmpSwap,
                  onClose: closeCmp,
                  compareNotice: cmpUpgradeNoticeText,
                  headerExtra: directOpenVersionsBtn,
                  fullscreen: !isCompactMobile && cmpFullscreen,
                  onToggleFullscreen: !isCompactMobile ? () => setCmpFullscreen((v) => !v) : undefined,
                  compact: isCompactMobile,
                })
                : isPreviewImageFile
                ? h(VersionSvgComparePanel, {
                  dir: props.dir,
                  unitId: sel,
                  output: String(detail?.output ?? ''),
                  title: selDisplayTitle,
                  leftVersion: cmpA,
                  rightVersion: cmpB,
                  versions,
                  versionOptions: cmpVersionOptions,
                  onChangeLeft: handleCmpLeft,
                  onChangeRight: handleCmpRight,
                  onSwap: handleCmpSwap,
                  onZoom: setArtZoom,
                  onComparePair: setCmpImgPair,
                  onClose: closeCmp,
                  compareNotice: cmpUpgradeNoticeText,
                  headerExtra: directOpenVersionsBtn,
                  fullscreen: !isCompactMobile && cmpFullscreen,
                  onToggleFullscreen: !isCompactMobile ? () => setCmpFullscreen((v) => !v) : undefined,
                  compact: isCompactMobile,
                })
                : cmpText == null ? null : (() => {
                  const allRows = detail?.versions ?? []
                  const leftMissing = findUnarchivedImageRels(cmpText.a, cmpA, currentVerN, allRows)
                  const rightMissing = findUnarchivedImageRels(cmpText.b, cmpB, currentVerN, allRows)
                  const missingLabels = [
                    ...(leftMissing.length > 0 ? ['v' + String(cmpA)] : []),
                    ...(rightMissing.length > 0 && cmpB !== cmpA ? ['v' + String(cmpB)] : []),
                  ]
                  const cmpMediaNotice = missingLabels.length > 0
                    ? '提示：' + missingLabels.join('、') + ' 归档于插图快照生效前，未能保留当时的旧图，对应插图当前显示为磁盘最新图；此后新生成或重生成的版本将自动独立保存每版插图。'
                    : undefined
                  return h(RedlineView, {
                    left: isFormNode ? localizeInfoList(cmpText.a, formLabels) : cmpText.a,
                    right: isFormNode ? localizeInfoList(cmpText.b, formLabels) : cmpText.b,
                    leftLabel: 'v' + String(cmpA),
                    rightLabel: 'v' + String(cmpB),
                    compareNotice: cmpUpgradeNoticeText,
                    mediaNotice: cmpMediaNotice,
                    guardRef: cmpGuardRef,
                    versionOptions: cmpVersionOptions,
                    leftVersion: cmpA,
                    rightVersion: cmpB,
                    compareBusy: cmpBusy,
                    onChangeLeft: handleCmpLeft,
                    onChangeRight: handleCmpRight,
                    onSwap: handleCmpSwap,
                    modalHeader: {
                      title: 'v' + String(cmpA) + ' → v' + String(cmpB) + ' 差异'
                        + (selDisplayTitle !== '' ? ' · ' + selDisplayTitle : ''),
                      onClose: closeCmp,
                      extraAction: directOpenVersionsBtn,
                      fullscreen: !isCompactMobile && cmpFullscreen,
                      onToggleFullscreen: !isCompactMobile ? () => setCmpFullscreen((v) => !v) : undefined,
                    },
                    dir: props.dir,
                    nodeId: sel,
                    nodeTitle: selDisplayTitle,
                    chapterNum: selStat != null ? (detailNums?.[selStat.id] ?? treeNums?.[selStat.id]) : undefined,
                    leftResolveImageSrc: createVersionImageResolver(
                      props.dir, sel, cmpA, detail?.versions ?? [], (rel) => contentMediaUrl(props.dir, rel),
                    ),
                    rightResolveImageSrc: createVersionImageResolver(
                      props.dir, sel, cmpB, detail?.versions ?? [], (rel) => contentMediaUrl(props.dir, rel),
                    ),
                    leftMediaSha1Map: buildVersionMediaSha1Map(detail?.versions ?? [], cmpA),
                    rightMediaSha1Map: buildVersionMediaSha1Map(detail?.versions ?? [], cmpB),
                    onPreviewImage: setArtZoom,
                    onCompareImagePair: setCmpImgPair,
                    canEditRight: detail?.isFile !== true && !isFormNode && cmpB === (detail?.current ?? -1) && sel !== '',
                    rightSha1: detail?.versions?.find((v) => v.n === cmpB)?.sha1,
                    toast: props.toast,
                    onStartEdit: () => setCmpUpgradeNotice(null),
                    onRightSaved: (res) => {
                      const savedSel = sel
                      setCmpUpgradeNotice(null)
                      textCache.current = new Map()
                      const nextN = res.n ?? cmpB
                      if (res.unchanged !== true && nextN > 0) {
                        textCache.current.set(nextN, res.text)
                        setCmpB(nextN)
                        setCmpText((prev) => (prev == null ? prev : { a: prev.a, b: res.text }))
                        setSelectedVerN(nextN)
                        setReading({ n: nextN, text: res.text })
                        setDetail((prev) => (prev == null ? prev : { ...prev, current: nextN }))
                      }
                      props.onContentChanged?.()
                      void loadOv()
                      void apiGet<VersionList>(API + '/unit/versions?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(savedSel))
                        .then((r) => { if (r.ok === true && selRef.current === savedSel) setDetail(r) })
                    },
                    onMediaSaved: () => {
                      const savedSel = sel
                      setCmpUpgradeNotice(null)
                      props.onContentChanged?.()
                      void loadOv()
                      if (savedSel !== '') {
                        void apiGet<VersionList>(API + '/unit/versions?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(savedSel))
                          .then((r) => {
                            if (r.ok === true && selRef.current === savedSel) {
                              setDetail(r)
                              if (r.current != null && r.current > 0) {
                                setCmpB(r.current)
                                setSelectedVerN(r.current)
                              }
                            }
                          })
                      }
                    },
                  })
                })(),
            ),
          ),
        ))
      return typeof document !== 'undefined' && document.body != null
        ? createPortal(cmpOverlayEl, document.body, 'vc-cmp')
        : cmpOverlayEl
    })()
    : null

  /** 直达对比数据加载中：仅渲染极轻的对比加载蒙层/卡片（含关闭按钮 / Esc 可取消退出），不闪出底层版本管理大窗口 */
  const directLoadingPortalEl = directCompareMode && cmpPortalEl == null && detailErr === ''
    ? (() => {
      const loadingOverlayEl = h('div', {
        key: 'vc-direct-loading',
        className: 'sw-sheetwrap sw-vc-cmp-wrap sw-vc-cmp-loading-wrap',
        onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
          maskDown.current = e.target === e.currentTarget
        },
        onClick: (e: { target: unknown; currentTarget: unknown }) => {
          const hit = maskDown.current && e.target === e.currentTarget
          maskDown.current = false
          if (hit) props.onBack()
        },
      },
        h('div', {
          className: 'sw-vc-cmp-loading-card',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '正在加载版本对比',
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('div', { className: 'sw-vc-cmp-loading-info' },
            h('div', { className: 'sw-vc-cmp-loading-t' }, '正在加载版本对比…'),
            selDisplayTitle !== ''
              ? h('div', { className: 'sw-vc-cmp-loading-sub', title: selDisplayTitle }, selDisplayTitle)
              : null,
          ),
          h('button', {
            type: 'button',
            className: 'sw-x',
            title: '取消并关闭',
            'aria-label': '取消并关闭',
            onClick: props.onBack,
          }, '×'),
        ),
      )
      return typeof document !== 'undefined' && document.body != null
        ? createPortal(loadingOverlayEl, document.body, 'vc-direct-loading')
        : loadingOverlayEl
    })()
    : null

  if (directCompareMode) {
    return [
      cmpPortalEl ?? directLoadingPortalEl,
      h(ImageLightbox, { key: 'vc-img-box', src: artZoom, onClose: () => setArtZoom('') }),
      h(ImageCompareLightbox, { key: 'vc-img-cmp', pair: cmpImgPair, onClose: () => setCmpImgPair(null) }),
    ]
  }

  return h('div', { className: 'sw-vc' + (!isCompactMobile ? ' sw-split-shell' : '') },
    isCompactMobile
      ? h('div', { className: 'sw-vc-head' },
        h('div', { className: 'sw-hdr-titlewrap' },
          h('span', { className: 'sw-title sw-hdr-title' }, '版本管理'),
        ),
        mobilePane === 'list'
          ? h('div', { className: 'sw-seg sw-vc-tabseg', role: 'tablist', 'aria-label': '版本视图' },
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': tab === 'nodes',
              className: tab === 'nodes' ? 'on' : undefined,
              onClick: () => { setTab('nodes'); setMobilePane('list') },
            }, '节点版本'),
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': tab === 'merge',
              className: tab === 'merge' ? 'on' : undefined,
              onClick: () => { setTab('merge'); setMobilePane('list') },
            }, '合稿版本'),
          )
          : null,
        h('div', { className: 'sw-grow' }),
        h(InfoHelpButton, {
          title: '内容版本说明',
          items: [
            { label: '版本库占用', value: fmtBytes(ov?.totalBytes ?? 0) },
            { label: '章节总数', value: String(nodes.length) + ' 节' },
            '每次生成成功、手动保存或回滚都会新建一版；支持任意两版红字对照与一键回滚。',
          ],
        }),
        h('button', { type: 'button', className: 'sw-x', onClick: props.onBack, title: '关闭内容版本', 'aria-label': '关闭弹层' }, '×'),
      )
      : null,
    tab === 'nodes' ? nodeTab : mergeTab,
    cmpPortalEl,
    /** 合稿版本对比宽弹窗：左右两列对照 + 下方「组成变化」折叠区 */
    mcmp == null
      ? null
      : (() => {
        const changedNodes = mcmp.nodes.filter((x) => x.changed)
        const mcmpOverlayEl = h('div', {
          className: 'sw-sheetwrap sw-vc-cmp-wrap' + (!isCompactMobile && cmpFullscreen ? ' is-fullscreen' : ''),
          onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
            maskDown.current = e.target === e.currentTarget
          },
          onClick: (e: { target: unknown; currentTarget: unknown }) => {
            const hit = maskDown.current && e.target === e.currentTarget
            maskDown.current = false
            if (hit) setMcmp(null)
          },
        },
          h('div', {
            className: 'sw-sheet wide sw-sheet-cmp' + (!isCompactMobile && cmpFullscreen ? ' is-fullscreen' : ''),
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': 'v' + String(mcmp.from) + ' → v' + String(mcmp.to) + ' 合稿版本对比',
            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          },
            h('div', { className: 'sw-sheet-h' },
              h('span', { className: 'sw-sheet-t' }, 'v' + String(mcmp.from) + ' → v' + String(mcmp.to) + ' 合稿版本对比'),
              h('span', { className: 'sw-sheet-s' }, '左右对照整册正文变化 · ' + String(changedNodes.length) + ' 个组成节点有变化'),
              h('span', { className: 'sw-grow' }),
              !isCompactMobile
                ? h('button', {
                  type: 'button',
                  className: 'sw-imp-fsbtn' + (cmpFullscreen ? ' on' : ''),
                  title: cmpFullscreen ? '退出全屏 (Esc)' : '全屏对比',
                  'aria-label': cmpFullscreen ? '退出全屏 (Esc)' : '全屏对比',
                  'aria-pressed': cmpFullscreen,
                  onClick: () => setCmpFullscreen((v) => !v),
                }, renderFullscreenSvgIcon(cmpFullscreen))
                : null,
              h('button', { className: 'sw-x', title: '关闭', 'aria-label': '关闭', onClick: () => setMcmp(null) }, '×'),
            ),
            h('div', { className: 'sw-sheet-b' },
              h('div', { className: 'sw-cmp-body sw-cmp-body-merge' },
                h(RedlineView, {
                  left: mcmp.left,
                  right: mcmp.right,
                  leftLabel: 'v' + String(mcmp.from),
                  rightLabel: 'v' + String(mcmp.to),
                  dir: props.dir,
                  onPreviewImage: setArtZoom,
                  onCompareImagePair: setCmpImgPair,
                }),
                h('div', { className: 'sw-vc-nodechg' + (mcmpNodesOpen ? '' : ' collapsed') },
                  h('div', { className: 'sw-vc-reader-h' },
                    h('b', null, '组成变化'),
                    h('span', { className: 'sw-hint' }, changedNodes.length === 0 ? '两版的节点版本完全一致' : '共 ' + String(changedNodes.length) + ' 节有变化'),
                    h('span', { className: 'sw-grow' }),
                    changedNodes.length === 0
                      ? null
                      : h('button', {
                        className: 'sw-mini',
                        onClick: () => setMcmpNodesOpen((v) => !v),
                      }, mcmpNodesOpen ? '收起' : '展开'),
                  ),
                  mcmpNodesOpen && changedNodes.length > 0
                    ? h('div', { className: 'sw-vc-nodechg-list' },
                      changedNodes.slice(0, 80).map((x) => h('div', { className: 'sw-vc-nodechg-row', key: x.id },
                        h('span', { className: 'sw-vc-nodechg-t', title: x.id }, x.title),
                        h('span', { className: 'sw-hint' }, 'v' + String(x.fromN) + ' → v' + String(x.toN)),
                      )),
                    )
                    : null,
                ),
              ),
            ),
          ))
        return typeof document !== 'undefined' && document.body != null
          ? createPortal(mcmpOverlayEl, document.body)
          : mcmpOverlayEl
      })(),
    h(ImageLightbox, { src: artZoom, onClose: () => setArtZoom('') }),
    h(ImageCompareLightbox, { pair: cmpImgPair, onClose: () => setCmpImgPair(null) }),
  )
}
