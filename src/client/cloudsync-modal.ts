/**
 * 多云增量云同步弹层（支持 Microsoft OneDrive 与华为云 OBS，基于 Sheet + ConfirmDialog，全端自适应）：
 *  - 顶部连接状态区：未连接/更改设置态提供双云分段切换器（OneDrive 设备码授权 / 华为云 OBS AK+SK 直连测试），
 *    已连接态展示当前厂商徽章、账号或桶信息、云端目录路径、自动同步开关与刷新/设置/断开操作；
 *  - 区块一：项目同步（本地与云端合并列表、6 态状态胶囊、版本/时间对比、行级推送/拉取/删云端、409 冲突确认）；
 *  - 区块二：全局资产库同步（scenarios / library / formats / covers / deliverables / shared 紧凑摘要与一键推拉）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import {
  type CloudProviderId,
  HUAWEI_OBS_ENDPOINT_PRESETS,
  cloudModalCacheKey,
  cloudProviderFullLabel,
  cloudProviderLabel,
  formatCloudRootDisplay,
  formatDeleteRemoteNotice,
  matchObsPreset,
  normalizeCloudProvider,
  normalizeObsEndpointText,
  validateObsFormInput,
} from './cloudsync-config-logic.js'
import { API, apiGet, apiPost } from './http.js'
import { ConfirmDialog, InfoHelpButton, Sheet, fmtLocalFull } from './ui-shared.js'

export type CloudSyncStatusKey =
  | 'synced'
  | 'local_ahead'
  | 'remote_ahead'
  | 'conflict'
  | 'local_only'
  | 'remote_only'

interface CloudAccount {
  displayName?: string
  email?: string
}

interface ObsStatusPayload {
  endpoint?: string
  bucket?: string
  accessKeyId?: string
  hasSecretKey?: boolean
  verifiedAt?: string | null
}

interface CloudStatusResponse {
  ok?: boolean
  error?: string
  provider?: CloudProviderId
  clientId?: string
  remoteRoot?: string
  proxyUrl?: string
  autoSync?: boolean
  connected?: boolean
  account?: CloudAccount | null
  obs?: ObsStatusPayload | null
  updatedAt?: string | null
}

interface DeviceStartResponse {
  ok?: boolean
  error?: string
  deviceCode?: string
  userCode?: string
  verificationUri?: string
  expiresIn?: number
  interval?: number
  message?: string
}

interface DevicePollResponse {
  ok?: boolean
  error?: string
  status?: 'pending' | 'slow_down' | 'connected'
  account?: CloudAccount
}

interface ProjectOverviewItem {
  projectName: string
  displayName: string
  projectDir: string | null
  status: CloudSyncStatusKey
  localVersion: number | null
  remoteVersion: number | null
  baseVersion: number | null
  lastSyncAt: string | null
  remoteUpdatedAt: string | null
  remoteDeviceName: string | null
}

interface AssetsOverview {
  status: CloudSyncStatusKey
  localFileCount: number
  remoteFileCount: number
  localVersion: number | null
  remoteVersion: number | null
  lastSyncAt: string | null
  remoteUpdatedAt: string | null
  remoteDeviceName: string | null
}

interface CloudOverviewResponse {
  ok?: boolean
  error?: string
  remoteRoot?: string
  projects?: ProjectOverviewItem[]
  assets?: AssetsOverview
  cached?: boolean
  fetchedAt?: string
}

interface CachedCloudModalState {
  cacheKey: string
  provider: CloudProviderId
  connected: boolean
  account: CloudAccount | null
  clientId: string
  remoteRoot: string
  proxyUrl: string
  autoSync: boolean
  obsEndpoint: string
  obsBucket: string
  obsAccessKeyId: string
  obsHasSavedSecret: boolean
  overview: { projects: ProjectOverviewItem[]; assets: AssetsOverview | null } | null
}

/** 模块级轻缓存（按 provider / endpoint / bucket / remoteRoot 隔离）：二次打开云同步弹窗零白屏秒开 */
let lastCloudModalCache: CachedCloudModalState | null = null

interface SyncActionResponse {
  ok?: boolean
  error?: string
  code?: string
  conflict?: boolean
  reason?: 'remote_newer' | 'local_newer'
  localVersion?: number
  remoteVersion?: number
  baseVersion?: number
  projectDir?: string
  projectName?: string
  uploaded?: number
  downloaded?: number
  deleted?: number
  skipped?: number
  boardVersion?: number
}

interface CloudProgressActive {
  id: string
  scope: 'project' | 'assets'
  action: 'push' | 'pull'
  targetName: string
  phase: 'scanning' | 'packing' | 'transferring' | 'extracting' | 'manifest' | 'done'
  done: number
  total: number
  detail?: string
  bytesDone?: number
  bytesTotal?: number
  startedAt?: number
  updatedAt?: number
  cancelling?: boolean
}

interface CloudProgressResponse {
  ok?: boolean
  active?: CloudProgressActive | null
}

interface PendingConflict {
  scope: 'project' | 'assets'
  action: 'push' | 'pull'
  projectName?: string
  projectDir?: string
  displayName: string
  reason: 'remote_newer' | 'local_newer'
  localVersion: number
  remoteVersion: number
  baseVersion: number
}

export interface CloudSyncModalProps {
  onClose: () => void
  toast: (s: string) => void
  /** 工作台内打开时传入当前项目路径，用于置顶高亮 */
  currentProjectDir?: string
  /** 工作台内打开时传入当前项目名 */
  currentProjectName?: string
  /** 推送/拉取成功回调 */
  onSynced?: (info: { kind: 'project' | 'assets'; action: 'push' | 'pull' | 'delete_remote'; projectName?: string; projectDir?: string; boardVersion?: number }) => void
  /** 连接状态变化回调（同步首页/工作台顶栏绿点） */
  onStatusChange?: (connected: boolean) => void
  /** 自动同步开关变化回调 */
  onAutoSyncChange?: (autoSync: boolean) => void
}

const STATUS_META: Record<CloudSyncStatusKey, { label: string; cls: string }> = {
  synced: { label: '已同步', cls: 'ok' },
  local_ahead: { label: '本地有更新', cls: 'local' },
  remote_ahead: { label: '云端有更新', cls: 'remote' },
  conflict: { label: '两端均有改动', cls: 'conflict' },
  remote_only: { label: '仅在云端', cls: 'remote-only' },
  local_only: { label: '仅在本地', cls: 'local-only' },
}

function normPathKey(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function fmtShortTime(iso: string | null): string {
  if (!iso) return ''
  try {
    const s = fmtLocalFull(iso)
    return s || iso.slice(0, 16).replace('T', ' ')
  } catch {
    return iso.slice(0, 16).replace('T', ' ')
  }
}

function fmtBytesCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  if (n < 1024) return `${Math.round(n)} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`
}

function describeSyncProgress(p: CloudProgressActive): {
  title: string
  statusText: string
  pct: number
  indeterminate: boolean
} {
  const actLabel = p.action === 'push' ? '正在推送' : '正在拉取'
  const title = p.scope === 'assets'
    ? `${actLabel}全局资产库`
    : `${actLabel}「${p.targetName}」`

  if (p.cancelling) {
    return { title, statusText: '正在取消同步…', pct: 100, indeterminate: true }
  }

  const detail = (p.detail ?? '').trim()
  switch (p.phase) {
    case 'scanning':
      return {
        title,
        statusText: detail || '正在扫描并比对指纹…',
        pct: 10,
        indeterminate: true,
      }
    case 'packing': {
      const text = detail || (p.total > 0 ? `正在打包 ${p.total} 个小文件…` : '正在打包小文件…')
      const pct = p.total > 0 ? Math.min(25, 12 + Math.round((p.done / p.total) * 13)) : 18
      return { title, statusText: text, pct, indeterminate: p.done === 0 }
    }
    case 'transferring': {
      const total = Math.max(0, p.total)
      const done = Math.max(0, Math.min(total || p.done, p.done))
      if (total > 0) {
        const pctNum = Math.round((done / total) * 100)
        const detailPart = detail !== '' ? ` · ${detail}` : ''
        const bytesPart = typeof p.bytesTotal === 'number' && p.bytesTotal > 0
          ? `（${fmtBytesCompact(p.bytesDone ?? 0)} / ${fmtBytesCompact(p.bytesTotal)}）`
          : ''
        return {
          title,
          statusText: `正在传输：${done} / ${total}（${pctNum}%）${detailPart}${bytesPart}`,
          pct: Math.max(8, Math.min(94, pctNum)),
          indeterminate: false,
        }
      }
      return {
        title,
        statusText: detail || '正在传输文件…',
        pct: 40,
        indeterminate: true,
      }
    }
    case 'extracting': {
      const total = Math.max(0, p.total)
      const done = Math.max(0, Math.min(total || p.done, p.done))
      const pctNum = total > 0 ? Math.round((done / total) * 100) : 75
      const text = total > 0
        ? `正在解包：${done} / ${total}（${pctNum}%）${detail !== '' && !detail.startsWith('正在解包') ? ' · ' + detail : ''}`
        : (detail || '正在解包小文件…')
      return {
        title,
        statusText: text,
        pct: Math.max(60, Math.min(95, pctNum)),
        indeterminate: false,
      }
    }
    case 'manifest':
      return {
        title,
        statusText: detail || '正在确认同步清单…',
        pct: 96,
        indeterminate: false,
      }
    case 'done':
      return {
        title,
        statusText: detail || '同步完成',
        pct: 100,
        indeterminate: false,
      }
    default:
      return {
        title,
        statusText: detail || '正在同步…',
        pct: 30,
        indeterminate: true,
      }
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard != null && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* fallback below */ }
  try {
    if (typeof document === 'undefined') return false
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

/** 简洁云朵图标（供弹窗与入口共用） */
export function cloudIconSvg(size = 16, className?: string): unknown {
  return h('svg', {
    className,
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  },
    h('path', { d: 'M4.5 12.5h7.2a2.8 2.8 0 0 0 .3-5.58A4 4 0 0 0 4.3 5.6 2.7 2.7 0 0 0 4.5 12.5Z' }),
  )
}

export function CloudSyncModal(props: CloudSyncModalProps): unknown {
  const [loadingStatus, setLoadingStatus] = useState(() => lastCloudModalCache == null)
  const [provider, setProvider] = useState<CloudProviderId>(() => lastCloudModalCache?.provider ?? 'onedrive')
  const [formProvider, setFormProvider] = useState<CloudProviderId>(() => lastCloudModalCache?.provider ?? 'onedrive')
  const [connected, setConnected] = useState(() => lastCloudModalCache?.connected === true)
  const [account, setAccount] = useState<CloudAccount | null>(() => lastCloudModalCache?.account ?? null)
  const [clientId, setClientId] = useState(() => lastCloudModalCache?.clientId ?? '')
  const [remoteRoot, setRemoteRoot] = useState(() => lastCloudModalCache?.remoteRoot || 'DSH-方案工作台')
  const [proxyUrl, setProxyUrl] = useState(() => lastCloudModalCache?.proxyUrl ?? '')
  const [autoSync, setAutoSync] = useState(() => lastCloudModalCache?.autoSync ?? true)
  const [obsEndpoint, setObsEndpoint] = useState(() => lastCloudModalCache?.obsEndpoint ?? '')
  const [obsBucket, setObsBucket] = useState(() => lastCloudModalCache?.obsBucket ?? '')
  const [obsAccessKeyId, setObsAccessKeyId] = useState(() => lastCloudModalCache?.obsAccessKeyId ?? '')
  const [obsSecretAccessKey, setObsSecretAccessKey] = useState('')
  const [obsHasSavedSecret, setObsHasSavedSecret] = useState(() => lastCloudModalCache?.obsHasSavedSecret === true)
  const [obsShowSecret, setObsShowSecret] = useState(false)
  const [savedObs, setSavedObs] = useState<{ endpoint: string; bucket: string; accessKeyId: string }>(() => ({
    endpoint: lastCloudModalCache?.obsEndpoint ?? '',
    bucket: lastCloudModalCache?.obsBucket ?? '',
    accessKeyId: lastCloudModalCache?.obsAccessKeyId ?? '',
  }))
  const [connectingObs, setConnectingObs] = useState(false)
  const [savingAutoSync, setSavingAutoSync] = useState(false)
  const [editingCfg, setEditingCfg] = useState(false)
  const [savingCfg, setSavingCfg] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)

  // Device Code Flow 登录态
  const [startingAuth, setStartingAuth] = useState(false)
  const [deviceFlow, setDeviceFlow] = useState<{
    deviceCode: string
    userCode: string
    verificationUri: string
    interval: number
    expiresIn: number
    message: string
  } | null>(null)
  const [pollHint, setPollHint] = useState('')

  // 总览与同步操作态（默认承接模块级轻缓存，秒开后后台静默核对云端最新状态）
  const [loadingOverview, setLoadingOverview] = useState(false)
  const [revalidating, setRevalidating] = useState(false)
  const [overview, setOverview] = useState<{ projects: ProjectOverviewItem[]; assets: AssetsOverview | null } | null>(
    () => (lastCloudModalCache?.connected === true ? lastCloudModalCache.overview : null),
  )
  const [err, setErr] = useState('')
  /** 行级或资产库同步中标识：`proj:<name>:push` / `proj:<name>:pull` / `assets:push` / `assets:pull` */
  const [busyKey, setBusyKey] = useState('')
  const [conflict, setConflict] = useState<PendingConflict | null>(null)
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<ProjectOverviewItem | null>(null)
  const [syncProgress, setSyncProgress] = useState<CloudProgressActive | null>(null)
  const [cancellingSync, setCancellingSync] = useState(false)

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const progressTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const progressInFlightRef = useRef(false)
  const unmountedRef = useRef(false)
  const statusCbRef = useRef(props.onStatusChange)
  statusCbRef.current = props.onStatusChange
  const autoSyncCbRef = useRef(props.onAutoSyncChange)
  autoSyncCbRef.current = props.onAutoSyncChange
  const toastRef = useRef(props.toast)
  toastRef.current = props.toast
  const onSyncedRef = useRef(props.onSynced)
  onSyncedRef.current = props.onSynced

  const clearPollTimer = (): void => {
    if (pollTimerRef.current != null) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }

  const clearProgressTimer = (): void => {
    if (progressTimerRef.current != null) {
      clearInterval(progressTimerRef.current)
      progressTimerRef.current = null
    }
    progressInFlightRef.current = false
  }

  const updateOverviewCache = (nextOverview: { projects: ProjectOverviewItem[]; assets: AssetsOverview | null } | null, nextRemoteRoot?: string): void => {
    if (lastCloudModalCache != null) {
      const mergedRoot = nextRemoteRoot || lastCloudModalCache.remoteRoot
      lastCloudModalCache = {
        ...lastCloudModalCache,
        remoteRoot: mergedRoot,
        cacheKey: cloudModalCacheKey({
          provider: lastCloudModalCache.provider,
          remoteRoot: mergedRoot,
          obsEndpoint: lastCloudModalCache.obsEndpoint,
          obsBucket: lastCloudModalCache.obsBucket,
        }),
        overview: nextOverview,
      }
    }
  }

  const startProgressPolling = (
    scope: 'project' | 'assets',
    action: 'push' | 'pull',
    targetName: string,
    opts?: { initialActive?: CloudProgressActive; watchFinish?: boolean },
  ): void => {
    clearProgressTimer()
    setCancellingSync(opts?.initialActive?.cancelling === true)
    let lastActive: CloudProgressActive = opts?.initialActive ?? {
      id: '',
      scope,
      action,
      targetName,
      phase: 'scanning',
      done: 0,
      total: 1,
      detail: '正在扫描并比对指纹…',
    }
    setSyncProgress(lastActive)
    const pollOnce = (): void => {
      if (unmountedRef.current || progressInFlightRef.current) return
      progressInFlightRef.current = true
      void apiGet<CloudProgressResponse>(API + '/cloud/progress')
        .then((j) => {
          if (unmountedRef.current) return
          if (j.ok === true && j.active != null) {
            lastActive = j.active
            setSyncProgress(j.active)
          } else if (opts?.watchFinish === true && j.ok === true && j.active == null) {
            clearProgressTimer()
            setSyncProgress(null)
            setCancellingSync(false)
            setBusyKey('')
            updateOverviewCache(null)
            const verb = lastActive.action === 'push' ? '推送' : '拉取'
            toastRef.current(`后台${verb}「${lastActive.targetName}」已完成`)
            onSyncedRef.current?.({
              kind: lastActive.scope,
              action: lastActive.action,
              ...(lastActive.scope === 'project' ? { projectName: lastActive.targetName } : {}),
            })
            void loadOverview({ forceRefresh: true, silent: true })
          }
        })
        .catch(() => { /* 轮询偶发失败忽略，等待下一次 */ })
        .finally(() => {
          progressInFlightRef.current = false
        })
    }
    progressTimerRef.current = setInterval(pollOnce, 400)
  }

  const attachBackgroundProgress = (active: CloudProgressActive): void => {
    const key = active.scope === 'assets'
      ? `assets:${active.action}`
      : `proj:${active.targetName}:${active.action}`
    setBusyKey(key)
    startProgressPolling(active.scope, active.action, active.targetName, {
      initialActive: active,
      watchFinish: true,
    })
  }

  const stopProgressPolling = (): void => {
    clearProgressTimer()
    if (!unmountedRef.current) {
      setSyncProgress(null)
      setCancellingSync(false)
    }
  }

  const handleCancelSync = async (): Promise<void> => {
    if (cancellingSync) return
    setCancellingSync(true)
    setSyncProgress((prev) => (prev != null ? { ...prev, cancelling: true, detail: '正在取消同步…' } : prev))
    try {
      await apiPost<{ ok?: boolean; cancelled?: boolean }>(API + '/cloud/cancel', {})
    } catch { /* 忽略取消请求自身网络异常，主请求将很快返回 */ }
  }

  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
      clearPollTimer()
      clearProgressTimer()
    }
  }, [])

  const loadOverview = async (opts: { forceRefresh?: boolean; silent?: boolean } = {}): Promise<void> => {
    const forceRefresh = opts.forceRefresh === true
    const silent = opts.silent === true
    if (silent) {
      setRevalidating(true)
    } else {
      setLoadingOverview(true)
      setErr('')
    }
    try {
      const url = API + '/cloud/overview' + (forceRefresh ? '?refresh=1' : '?cached=1')
      const j = await apiGet<CloudOverviewResponse>(url)
      if (unmountedRef.current) return
      if (j.ok !== true) {
        if (!silent) setErr(String(j.error ?? '读取云端同步状态失败'))
        return
      }
      const nextRoot = typeof j.remoteRoot === 'string' && j.remoteRoot !== '' ? j.remoteRoot : undefined
      if (nextRoot != null) setRemoteRoot(nextRoot)
      const nextOv = {
        projects: Array.isArray(j.projects) ? j.projects : [],
        assets: j.assets ?? null,
      }
      setOverview(nextOv)
      updateOverviewCache(nextOv, nextRoot)
    } catch (e) {
      if (!unmountedRef.current && !silent) setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (!unmountedRef.current) {
        if (silent) setRevalidating(false)
        else setLoadingOverview(false)
      }
    }
  }

  useEffect(() => {
    let alive = true
    const initOpen = async (): Promise<void> => {
      if (lastCloudModalCache == null) setLoadingStatus(true)
      setErr('')
      // 并行发起 /cloud/status、/cloud/progress 与 /cloud/overview?cached=1，实现秒开与后台任务无缝接管
      const statusP = apiGet<CloudStatusResponse>(API + '/cloud/status')
      const progressP = apiGet<CloudProgressResponse>(API + '/cloud/progress').catch(() => null)
      const cachedOvP = apiGet<CloudOverviewResponse>(API + '/cloud/overview?cached=1').catch(() => null)

      void progressP.then((pj) => {
        if (!alive || unmountedRef.current) return
        if (pj?.ok === true && pj.active != null) {
          attachBackgroundProgress(pj.active)
        }
      })

      try {
        const j = await statusP
        if (!alive || unmountedRef.current) return
        if (j.ok !== true) {
          setErr(String(j.error ?? '读取云同步配置失败'))
          return
        }
        const nextProvider = normalizeCloudProvider(j.provider)
        const isConn = j.connected === true
        const nextAuto = j.autoSync !== false
        const nextRoot = typeof j.remoteRoot === 'string' && j.remoteRoot !== '' ? j.remoteRoot : 'DSH-方案工作台'
        const nextClientId = typeof j.clientId === 'string' ? j.clientId : ''
        const nextProxy = typeof j.proxyUrl === 'string' ? j.proxyUrl : ''
        const nextObsEndpoint = typeof j.obs?.endpoint === 'string' ? j.obs.endpoint : ''
        const nextObsBucket = typeof j.obs?.bucket === 'string' ? j.obs.bucket : ''
        const nextObsAk = typeof j.obs?.accessKeyId === 'string' ? j.obs.accessKeyId : ''
        const nextObsHasSk = j.obs?.hasSecretKey === true
        const nextCacheKey = cloudModalCacheKey({
          provider: nextProvider,
          remoteRoot: nextRoot,
          obsEndpoint: nextObsEndpoint,
          obsBucket: nextObsBucket,
        })
        const sameTargetCachedOv = lastCloudModalCache != null && lastCloudModalCache.cacheKey === nextCacheKey
          ? lastCloudModalCache.overview
          : null

        setProvider(nextProvider)
        setFormProvider(nextProvider)
        setConnected(isConn)
        setAccount(j.account ?? null)
        setClientId(nextClientId)
        setRemoteRoot(nextRoot)
        setProxyUrl(nextProxy)
        setAutoSync(nextAuto)
        setObsEndpoint(nextObsEndpoint)
        setObsBucket(nextObsBucket)
        setObsAccessKeyId(nextObsAk)
        setObsHasSavedSecret(nextObsHasSk)
        setSavedObs({ endpoint: nextObsEndpoint, bucket: nextObsBucket, accessKeyId: nextObsAk })
        statusCbRef.current?.(isConn)
        autoSyncCbRef.current?.(nextAuto)

        lastCloudModalCache = {
          cacheKey: nextCacheKey,
          provider: nextProvider,
          connected: isConn,
          account: j.account ?? null,
          clientId: nextClientId,
          remoteRoot: nextRoot,
          proxyUrl: nextProxy,
          autoSync: nextAuto,
          obsEndpoint: nextObsEndpoint,
          obsBucket: nextObsBucket,
          obsAccessKeyId: nextObsAk,
          obsHasSavedSecret: nextObsHasSk,
          overview: isConn ? sameTargetCachedOv : null,
        }

        if (!isConn) {
          setOverview(null)
          return
        }
        if (sameTargetCachedOv == null) {
          setOverview(null)
          setLoadingOverview(true)
        }

        const cachedOv = await cachedOvP
        if (!alive || unmountedRef.current) return
        if (cachedOv?.ok === true) {
          const ovRoot = typeof cachedOv.remoteRoot === 'string' && cachedOv.remoteRoot !== '' ? cachedOv.remoteRoot : nextRoot
          const nextOv = {
            projects: Array.isArray(cachedOv.projects) ? cachedOv.projects : [],
            assets: cachedOv.assets ?? null,
          }
          setOverview(nextOv)
          setLoadingOverview(false)
          updateOverviewCache(nextOv, ovRoot)
          // 命中服务端缓存时，后台静默拉一次最新云端状态平滑更新列表
          if (cachedOv.cached === true) {
            void loadOverview({ forceRefresh: true, silent: true })
          }
        } else {
          void loadOverview({ forceRefresh: true, silent: sameTargetCachedOv != null })
        }
      } catch (e) {
        if (alive && !unmountedRef.current) setErr(e instanceof Error ? e.message : String(e))
      } finally {
        if (alive && !unmountedRef.current) setLoadingStatus(false)
      }
    }
    void initOpen()
    return () => { alive = false }
  }, [])

  const schedulePoll = (flow: { deviceCode: string; interval: number }, delaySec: number): void => {
    clearPollTimer()
    pollTimerRef.current = setTimeout(() => {
      void (async () => {
        if (unmountedRef.current) return
        try {
          const j = await apiPost<DevicePollResponse>(API + '/cloud/auth/poll', {
            deviceCode: flow.deviceCode,
            clientId: clientId.trim() || undefined,
            remoteRoot: remoteRoot.trim() || undefined,
          })
          if (unmountedRef.current) return
          if (j.ok !== true) {
            clearPollTimer()
            setDeviceFlow(null)
            setPollHint('')
            setErr(String(j.error ?? 'OneDrive 授权失败，请重试'))
            return
          }
          if (j.status === 'connected') {
            clearPollTimer()
            setDeviceFlow(null)
            setPollHint('')
            setEditingCfg(false)
            setProvider('onedrive')
            setFormProvider('onedrive')
            setConnected(true)
            setAccount(j.account ?? null)
            setOverview(null)
            lastCloudModalCache = null
            statusCbRef.current?.(true)
            props.toast('已连接 OneDrive' + (j.account?.displayName ? '（' + j.account.displayName + '）' : ''))
            void loadOverview({ forceRefresh: true })
            return
          }
          if (j.status === 'slow_down') {
            const nextSec = Math.min(30, delaySec + 5)
            setPollHint('微软服务器提示放慢轮询，等待授权完成…')
            schedulePoll({ ...flow, interval: nextSec }, nextSec)
            return
          }
          setPollHint('正在等待你在浏览器中完成微软账号授权…')
          schedulePoll(flow, delaySec)
        } catch (e) {
          if (unmountedRef.current) return
          clearPollTimer()
          setDeviceFlow(null)
          setPollHint('')
          setErr(e instanceof Error ? e.message : String(e))
        }
      })()
    }, Math.max(1, delaySec) * 1000)
  }

  const handleStartAuth = async (): Promise<void> => {
    const cid = clientId.trim()
    if (cid === '') {
      setErr('请先填写 Microsoft Entra 应用 Client ID')
      return
    }
    setStartingAuth(true)
    setErr('')
    clearPollTimer()
    try {
      const j = await apiPost<DeviceStartResponse>(API + '/cloud/auth/start', {
        clientId: cid,
        remoteRoot: remoteRoot.trim() || 'DSH-方案工作台',
        proxyUrl: proxyUrl.trim(),
      })
      if (unmountedRef.current) return
      if (j.ok !== true || !j.deviceCode || !j.userCode) {
        setErr(String(j.error ?? '启动设备登录失败'))
        return
      }
      const interval = typeof j.interval === 'number' && j.interval > 0 ? j.interval : 5
      const nextFlow = {
        deviceCode: j.deviceCode,
        userCode: j.userCode,
        verificationUri: j.verificationUri || 'https://microsoft.com/devicelogin',
        interval,
        expiresIn: typeof j.expiresIn === 'number' ? j.expiresIn : 900,
        message: typeof j.message === 'string' ? j.message : '',
      }
      setDeviceFlow(nextFlow)
      setPollHint('请复制设备码并在微软页面完成登录，授权后将自动连接…')
      schedulePoll({ deviceCode: nextFlow.deviceCode, interval }, interval)
    } catch (e) {
      if (!unmountedRef.current) setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (!unmountedRef.current) setStartingAuth(false)
    }
  }

  const handleCancelAuth = (): void => {
    clearPollTimer()
    setDeviceFlow(null)
    setPollHint('')
  }

  const handleToggleAutoSync = async (next: boolean): Promise<void> => {
    if (savingAutoSync) return
    const prev = autoSync
    setAutoSync(next)
    setSavingAutoSync(true)
    setErr('')
    autoSyncCbRef.current?.(next)
    try {
      const j = await apiPost<CloudStatusResponse>(API + '/cloud/config', { autoSync: next })
      if (unmountedRef.current) return
      if (j.ok !== true) {
        setAutoSync(prev)
        autoSyncCbRef.current?.(prev)
        setErr(String(j.error ?? '保存自动同步开关失败'))
        return
      }
      const confirmed = j.autoSync !== false
      setAutoSync(confirmed)
      autoSyncCbRef.current?.(confirmed)
      props.toast(confirmed ? '已开启自动同步' : '已关闭自动同步')
    } catch (e) {
      if (!unmountedRef.current) {
        setAutoSync(prev)
        autoSyncCbRef.current?.(prev)
        setErr(e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (!unmountedRef.current) setSavingAutoSync(false)
    }
  }

  const handleConnectObs = async (): Promise<void> => {
    const check = validateObsFormInput({
      endpoint: obsEndpoint,
      bucket: obsBucket,
      accessKeyId: obsAccessKeyId,
      secretAccessKey: obsSecretAccessKey,
      hasSavedSecret: obsHasSavedSecret,
    })
    if (!check.ok) {
      setErr(check.error)
      return
    }
    setConnectingObs(true)
    setErr('')
    clearPollTimer()
    setDeviceFlow(null)
    setPollHint('')
    try {
      const payload: Record<string, string> = {
        endpoint: obsEndpoint.trim(),
        bucket: obsBucket.trim(),
        accessKeyId: obsAccessKeyId.trim(),
        remoteRoot: remoteRoot.trim() || 'DSH-方案工作台',
        proxyUrl: proxyUrl.trim(),
      }
      if (obsSecretAccessKey !== '') {
        payload.secretAccessKey = obsSecretAccessKey
      }
      const j = await apiPost<CloudStatusResponse>(API + '/cloud/obs/connect', payload)
      if (unmountedRef.current) return
      if (j.ok !== true) {
        setErr(String(j.error ?? '连接华为云 OBS 失败'))
        return
      }
      const nextEp = typeof j.obs?.endpoint === 'string' ? j.obs.endpoint : normalizeObsEndpointText(obsEndpoint)
      const nextBk = typeof j.obs?.bucket === 'string' ? j.obs.bucket : obsBucket.trim()
      const nextAk = typeof j.obs?.accessKeyId === 'string' ? j.obs.accessKeyId : obsAccessKeyId.trim()
      const nextRoot = typeof j.remoteRoot === 'string' && j.remoteRoot !== '' ? j.remoteRoot : (remoteRoot.trim() || 'DSH-方案工作台')
      const nextProxy = typeof j.proxyUrl === 'string' ? j.proxyUrl : proxyUrl.trim()
      const nextAuto = j.autoSync !== false

      setProvider('huawei-obs')
      setFormProvider('huawei-obs')
      setConnected(true)
      setAccount(j.account ?? { displayName: '华为云 OBS · ' + nextBk, email: nextEp })
      setRemoteRoot(nextRoot)
      setProxyUrl(nextProxy)
      setAutoSync(nextAuto)
      setObsEndpoint(nextEp)
      setObsBucket(nextBk)
      setObsAccessKeyId(nextAk)
      setObsSecretAccessKey('')
      setObsShowSecret(false)
      setObsHasSavedSecret(j.obs?.hasSecretKey !== false)
      setSavedObs({ endpoint: nextEp, bucket: nextBk, accessKeyId: nextAk })
      setEditingCfg(false)
      setOverview(null)
      lastCloudModalCache = {
        cacheKey: cloudModalCacheKey({ provider: 'huawei-obs', remoteRoot: nextRoot, obsEndpoint: nextEp, obsBucket: nextBk }),
        provider: 'huawei-obs',
        connected: true,
        account: j.account ?? { displayName: '华为云 OBS · ' + nextBk, email: nextEp },
        clientId,
        remoteRoot: nextRoot,
        proxyUrl: nextProxy,
        autoSync: nextAuto,
        obsEndpoint: nextEp,
        obsBucket: nextBk,
        obsAccessKeyId: nextAk,
        obsHasSavedSecret: j.obs?.hasSecretKey !== false,
        overview: null,
      }
      statusCbRef.current?.(true)
      autoSyncCbRef.current?.(nextAuto)
      props.toast('已连接华为云 OBS（' + nextBk + '）')
      void loadOverview({ forceRefresh: true })
    } catch (e) {
      if (!unmountedRef.current) setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (!unmountedRef.current) setConnectingObs(false)
    }
  }

  const handleSaveConfig = async (): Promise<void> => {
    setSavingCfg(true)
    setErr('')
    try {
      const body: Record<string, unknown> = {
        provider: formProvider,
        remoteRoot: remoteRoot.trim() || 'DSH-方案工作台',
        proxyUrl: proxyUrl.trim(),
      }
      if (formProvider === 'onedrive') {
        body.clientId = clientId.trim()
      }
      const j = await apiPost<CloudStatusResponse>(API + '/cloud/config', body)
      if (unmountedRef.current) return
      if (j.ok !== true) {
        setErr(String(j.error ?? '保存配置失败'))
        return
      }
      const nextProvider = normalizeCloudProvider(j.provider ?? formProvider)
      const isConn = j.connected === true
      const nextAuto = j.autoSync !== false
      setProvider(nextProvider)
      setFormProvider(nextProvider)
      setConnected(isConn)
      setAccount(j.account ?? null)
      if (typeof j.remoteRoot === 'string') setRemoteRoot(j.remoteRoot)
      if (typeof j.proxyUrl === 'string') setProxyUrl(j.proxyUrl)
      setAutoSync(nextAuto)
      statusCbRef.current?.(isConn)
      autoSyncCbRef.current?.(nextAuto)
      setEditingCfg(false)
      props.toast('云同步配置已保存')
      lastCloudModalCache = null
      if (isConn) void loadOverview({ forceRefresh: true })
      else setOverview(null)
    } catch (e) {
      if (!unmountedRef.current) setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (!unmountedRef.current) setSavingCfg(false)
    }
  }

  const handleLogout = async (): Promise<void> => {
    clearPollTimer()
    setDeviceFlow(null)
    setPollHint('')
    setErr('')
    const prevProvider = provider
    try {
      const j = await apiPost<CloudStatusResponse>(API + '/cloud/auth/logout', {})
      if (unmountedRef.current) return
      if (j.ok !== true) {
        setErr(String(j.error ?? (prevProvider === 'huawei-obs' ? '断开连接失败' : '退出登录失败')))
        return
      }
      setConnected(false)
      setAccount(null)
      setOverview(null)
      if (prevProvider === 'huawei-obs') {
        setObsSecretAccessKey('')
        setObsHasSavedSecret(false)
      }
      lastCloudModalCache = null
      setEditingCfg(false)
      statusCbRef.current?.(false)
      props.toast(prevProvider === 'huawei-obs' ? '已断开华为云 OBS 连接' : '已退出 OneDrive 登录')
    } catch (e) {
      if (!unmountedRef.current) setErr(e instanceof Error ? e.message : String(e))
    }
  }

  const runProjectSync = async (
    item: { projectName: string; displayName: string; projectDir: string | null },
    action: 'push' | 'pull',
    force = false,
  ): Promise<void> => {
    const key = `proj:${item.projectName}:${action}`
    setBusyKey(key)
    setErr('')
    startProgressPolling('project', action, item.displayName || item.projectName)
    try {
      const endpoint = action === 'push' ? '/cloud/project/push' : '/cloud/project/pull'
      const payload = action === 'push'
        ? { projectName: item.projectName, ...(item.projectDir ? { project: item.projectDir } : {}), force }
        : { projectName: item.projectName, force }
      const j = await apiPost<SyncActionResponse>(API + endpoint, payload)
      if (j.conflict === true) {
        if (unmountedRef.current) {
          toastRef.current(`「${item.displayName || item.projectName}」同步检测到版本冲突，请重新打开「云同步」处理`)
          return
        }
        setConflict({
          scope: 'project',
          action,
          projectName: item.projectName,
          projectDir: item.projectDir ?? undefined,
          displayName: item.displayName || item.projectName,
          reason: j.reason === 'local_newer' ? 'local_newer' : 'remote_newer',
          localVersion: Number(j.localVersion ?? 0),
          remoteVersion: Number(j.remoteVersion ?? 0),
          baseVersion: Number(j.baseVersion ?? 0),
        })
        return
      }
      if (j.code === 'SYNC_ABORTED') {
        toastRef.current('已取消本次同步')
        return
      }
      if (j.ok !== true) {
        const msg = String(j.error ?? (action === 'push' ? '推送项目失败' : '拉取项目失败'))
        if (unmountedRef.current) toastRef.current(msg)
        else setErr(msg)
        return
      }
      const changed = action === 'push' ? Number(j.uploaded ?? 0) : Number(j.downloaded ?? 0)
      const deleted = Number(j.deleted ?? 0)
      const skipped = Number(j.skipped ?? 0)
      const verb = action === 'push' ? '已推送' : '已拉取'
      const delPart = deleted > 0 ? `，清理 ${deleted} 个多余文件` : ''
      updateOverviewCache(null)
      toastRef.current(`${verb}「${item.displayName || item.projectName}」${changed} 个变更文件${delPart}，跳过 ${skipped} 个未变文件`)
      onSyncedRef.current?.({
        kind: 'project',
        action,
        projectName: j.projectName ?? item.projectName,
        projectDir: j.projectDir ?? item.projectDir ?? undefined,
        boardVersion: typeof j.boardVersion === 'number' ? j.boardVersion : undefined,
      })
      if (!unmountedRef.current) void loadOverview({ forceRefresh: true, silent: true })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (unmountedRef.current) toastRef.current(msg)
      else setErr(msg)
    } finally {
      stopProgressPolling()
      if (!unmountedRef.current) setBusyKey('')
    }
  }

  const runAssetsSync = async (action: 'push' | 'pull', force = false): Promise<void> => {
    const key = `assets:${action}`
    setBusyKey(key)
    setErr('')
    startProgressPolling('assets', action, '全局资产库')
    try {
      const endpoint = action === 'push' ? '/cloud/assets/push' : '/cloud/assets/pull'
      const j = await apiPost<SyncActionResponse>(API + endpoint, { force })
      if (j.conflict === true) {
        if (unmountedRef.current) {
          toastRef.current('全局资产库同步检测到版本冲突，请重新打开「云同步」处理')
          return
        }
        setConflict({
          scope: 'assets',
          action,
          displayName: '全局资产库',
          reason: j.reason === 'local_newer' ? 'local_newer' : 'remote_newer',
          localVersion: Number(j.localVersion ?? 0),
          remoteVersion: Number(j.remoteVersion ?? 0),
          baseVersion: Number(j.baseVersion ?? 0),
        })
        return
      }
      if (j.code === 'SYNC_ABORTED') {
        toastRef.current('已取消本次同步')
        return
      }
      if (j.ok !== true) {
        const msg = String(j.error ?? (action === 'push' ? '推送资产库失败' : '拉取资产库失败'))
        if (unmountedRef.current) toastRef.current(msg)
        else setErr(msg)
        return
      }
      const changed = action === 'push' ? Number(j.uploaded ?? 0) : Number(j.downloaded ?? 0)
      const deleted = Number(j.deleted ?? 0)
      const skipped = Number(j.skipped ?? 0)
      const verb = action === 'push' ? '资产库已推送' : '资产库已拉取'
      const delPart = deleted > 0 ? `，清理 ${deleted} 个多余文件` : ''
      updateOverviewCache(null)
      toastRef.current(`${verb} ${changed} 个变更文件${delPart}，跳过 ${skipped} 个未变文件`)
      onSyncedRef.current?.({ kind: 'assets', action })
      if (!unmountedRef.current) void loadOverview({ forceRefresh: true, silent: true })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (unmountedRef.current) toastRef.current(msg)
      else setErr(msg)
    } finally {
      stopProgressPolling()
      if (!unmountedRef.current) setBusyKey('')
    }
  }

  const handleForceConflict = async (): Promise<void> => {
    const c = conflict
    if (c == null) return
    setConflict(null)
    if (c.scope === 'assets') {
      await runAssetsSync(c.action, true)
    } else if (c.projectName) {
      await runProjectSync({
        projectName: c.projectName,
        displayName: c.displayName,
        projectDir: c.projectDir ?? null,
      }, c.action, true)
    }
  }

  const runDeleteRemoteProject = async (item: ProjectOverviewItem): Promise<void> => {
    const key = `proj:${item.projectName}:delete`
    setBusyKey(key)
    setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; deleted?: boolean; projectName?: string }>(
        API + '/cloud/project/delete',
        {
          projectName: item.projectName,
          ...(item.projectDir ? { project: item.projectDir } : {}),
        },
      )
      if (j.ok !== true) {
        const msg = String(j.error ?? '删除云端项目备份失败')
        if (unmountedRef.current) toastRef.current(msg)
        else setErr(msg)
        return
      }
      updateOverviewCache(null)
      if (!unmountedRef.current) setConfirmDeleteItem(null)
      const title = item.displayName || item.projectName
      toastRef.current(
        j.deleted === false
          ? `云端已无「${title}」备份，列表已刷新`
          : (provider === 'huawei-obs'
            ? `已删除华为云 OBS 云端项目备份：「${title}」`
            : `已删除云端项目备份：「${title}」（可在 OneDrive 回收站找回）`),
      )
      onSyncedRef.current?.({
        kind: 'project',
        action: 'delete_remote',
        projectName: j.projectName ?? item.projectName,
        ...(item.projectDir ? { projectDir: item.projectDir } : {}),
      })
      if (!unmountedRef.current) void loadOverview({ forceRefresh: true, silent: true })
    } catch (e) {
      if (!unmountedRef.current) setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (!unmountedRef.current) setBusyKey('')
    }
  }

  const curDirKey = props.currentProjectDir ? normPathKey(props.currentProjectDir) : ''
  const curNameTrim = (props.currentProjectName ?? '').trim()

  const isCurrentProject = (item: ProjectOverviewItem): boolean => {
    if (curDirKey !== '' && item.projectDir && normPathKey(item.projectDir) === curDirKey) return true
    if (curNameTrim !== '' && (item.projectName === curNameTrim || item.displayName === curNameTrim)) return true
    return false
  }

  const sortedProjects = useMemo(() => {
    const list = overview?.projects ?? []
    if (curDirKey === '' && curNameTrim === '') return list
    return [...list].sort((a, b) => {
      const ca = isCurrentProject(a) ? 0 : 1
      const cb = isCurrentProject(b) ? 0 : 1
      if (ca !== cb) return ca - cb
      return a.projectName.localeCompare(b.projectName, 'zh-CN')
    })
  }, [overview?.projects, curDirKey, curNameTrim])

  const handleClose = (): void => {
    clearPollTimer()
    clearProgressTimer()
    props.onClose()
  }

  const anyBusy = busyKey !== '' || startingAuth || savingCfg || connectingObs
  const providerName = cloudProviderLabel(provider)
  const formLocked = startingAuth || savingCfg || connectingObs || deviceFlow != null
  const obsCredsDirty =
    normalizeObsEndpointText(obsEndpoint) !== normalizeObsEndpointText(savedObs.endpoint)
    || obsBucket.trim() !== savedObs.bucket.trim()
    || obsAccessKeyId.trim() !== savedObs.accessKeyId.trim()
    || obsSecretAccessKey !== ''

  const switchFormProvider = (next: CloudProviderId): void => {
    if (formLocked || next === formProvider) return
    setFormProvider(next)
    setGuideOpen(false)
    setErr('')
  }

  const renderConfigForm = (isEditingConnected: boolean): unknown => {
    const isObsForm = formProvider === 'huawei-obs'
    const isEditingSameProvider = isEditingConnected && formProvider === provider
    const formTitle = isEditingSameProvider
      ? `更改 ${cloudProviderLabel(formProvider)} 同步设置`
      : `连接 ${cloudProviderFullLabel(formProvider)}`
    const guideBtnLabel = guideOpen
      ? '收起指引 ▴'
      : (isObsForm ? '如何获取华为云 OBS 配置？ ▾' : '如何获取 Client ID？ ▾')

    return h('div', { className: 'sw-cs-cfg' },
      h('div', { className: 'sw-cs-provider-tabs', role: 'tablist', 'aria-label': '选择云存储服务' },
        h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': formProvider === 'onedrive',
          className: 'sw-cs-provider-tab' + (formProvider === 'onedrive' ? ' active' : ''),
          disabled: formLocked,
          onClick: () => switchFormProvider('onedrive'),
        }, 'Microsoft OneDrive'),
        h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': formProvider === 'huawei-obs',
          className: 'sw-cs-provider-tab' + (formProvider === 'huawei-obs' ? ' active' : ''),
          disabled: formLocked,
          onClick: () => switchFormProvider('huawei-obs'),
        }, '华为云 OBS'),
      ),
      h('div', { className: 'sw-cs-cfg-head' },
        h('span', { className: 'sw-cs-cfg-title' }, formTitle),
        h('button', {
          type: 'button',
          className: 'sw-cs-guide-btn',
          onClick: () => setGuideOpen((v) => !v),
        }, guideBtnLabel),
      ),
      guideOpen
        ? (isObsForm
          ? h('ol', { className: 'sw-cs-guide' },
            h('li', null, '登录华为云控制台 → 对象存储服务 OBS → 创建私有桶并记录桶名与访问域名。'),
            h('li', null, '右上角「我的凭证」→「访问密钥」新增并下载 AK / SK。'),
            h('li', null, '填入下方表单并点击「测试并连接」即可启用多端增量同步。'),
          )
          : h('ol', { className: 'sw-cs-guide' },
            h('li', null, '打开 Azure 门户 →「应用注册」→ 新建注册（支持个人微软账号与组织账号）。'),
            h('li', null, '进入「身份验证」→ 开启「允许公共客户端流（Device Code Flow）」并保存。'),
            h('li', null, '在「概述」页复制「应用程序(客户端) ID」，粘贴到下方输入框即可连接。'),
          ))
        : null,
      isObsForm
        ? [
          h('div', { key: 'obs-grid-1', className: 'sw-cs-form-grid' },
            h('label', { className: 'sw-cs-field' },
              h('span', { className: 'sw-cs-lbl' }, '常用区域预设'),
              h('select', {
                className: 'sw-in',
                value: matchObsPreset(obsEndpoint),
                disabled: formLocked,
                onChange: (e: { target: { value: string } }) => {
                  const val = e.target.value
                  if (val !== 'custom') setObsEndpoint(val)
                },
              }, HUAWEI_OBS_ENDPOINT_PRESETS.map((p) => h('option', { key: p.value, value: p.value }, p.label))),
            ),
            h('label', { className: 'sw-cs-field' },
              h('span', { className: 'sw-cs-lbl' }, '桶名称（Bucket）'),
              h('input', {
                type: 'text',
                className: 'sw-in',
                placeholder: '例如：my-solution-bucket',
                value: obsBucket,
                disabled: formLocked,
                onChange: (e: { target: { value: string } }) => setObsBucket(e.target.value),
              }),
            ),
          ),
          h('label', { key: 'obs-ep', className: 'sw-cs-field' },
            h('span', { className: 'sw-cs-lbl' }, '访问域名（Endpoint）'),
            h('input', {
              type: 'text',
              className: 'sw-in',
              placeholder: 'obs.cn-north-4.myhuaweicloud.com',
              value: obsEndpoint,
              disabled: formLocked,
              onChange: (e: { target: { value: string } }) => setObsEndpoint(e.target.value),
            }),
          ),
          h('div', { key: 'obs-grid-2', className: 'sw-cs-form-grid' },
            h('label', { className: 'sw-cs-field' },
              h('span', { className: 'sw-cs-lbl' }, 'Access Key ID（AK）'),
              h('input', {
                type: 'text',
                className: 'sw-in',
                placeholder: '请输入华为云访问密钥 ID',
                value: obsAccessKeyId,
                disabled: formLocked,
                onChange: (e: { target: { value: string } }) => setObsAccessKeyId(e.target.value),
              }),
            ),
            h('label', { className: 'sw-cs-field' },
              h('span', { className: 'sw-cs-lbl' }, 'Secret Access Key（SK）'),
              h('div', { className: 'sw-cs-secret-row' },
                h('input', {
                  type: obsShowSecret ? 'text' : 'password',
                  className: 'sw-in sw-cs-secret-in',
                  autoComplete: 'off',
                  placeholder: obsHasSavedSecret ? '已保存密钥，留空保持不变' : '请输入华为云私有访问密钥',
                  value: obsSecretAccessKey,
                  disabled: formLocked,
                  onChange: (e: { target: { value: string } }) => setObsSecretAccessKey(e.target.value),
                }),
                h('button', {
                  type: 'button',
                  className: 'sw-mini sw-cs-secret-toggle',
                  disabled: formLocked,
                  onClick: () => setObsShowSecret((v) => !v),
                }, obsShowSecret ? '隐藏' : '显示'),
              ),
            ),
          ),
          h('div', { key: 'obs-grid-3', className: 'sw-cs-form-grid' },
            h('label', { className: 'sw-cs-field' },
              h('span', { className: 'sw-cs-lbl' }, '云端根目录（对象前缀）'),
              h('input', {
                type: 'text',
                className: 'sw-in',
                placeholder: 'DSH-方案工作台',
                value: remoteRoot,
                disabled: formLocked,
                onChange: (e: { target: { value: string } }) => setRemoteRoot(e.target.value),
              }),
            ),
            h('label', { className: 'sw-cs-field' },
              h('span', { className: 'sw-cs-lbl' }, 'HTTP 代理（可选，如 http://127.0.0.1:7890）'),
              h('input', {
                type: 'text',
                className: 'sw-in',
                placeholder: '留空自动检测系统代理或直连',
                value: proxyUrl,
                disabled: formLocked,
                onChange: (e: { target: { value: string } }) => setProxyUrl(e.target.value),
              }),
            ),
          ),
          h('div', { key: 'obs-acts', className: 'sw-cs-cfg-acts' },
            isEditingConnected
              ? h('button', {
                type: 'button',
                className: 'sw-btn',
                disabled: savingCfg || connectingObs,
                onClick: () => { setEditingCfg(false); setFormProvider(provider); setErr('') },
              }, '取消')
              : null,
            isEditingSameProvider && !obsCredsDirty
              ? h('button', {
                type: 'button',
                className: 'sw-btn pri',
                disabled: savingCfg,
                onClick: () => { void handleSaveConfig() },
              }, savingCfg ? '保存中…' : '保存设置')
              : h('button', {
                type: 'button',
                className: 'sw-btn pri',
                disabled: connectingObs,
                onClick: () => { void handleConnectObs() },
              }, connectingObs
                ? '正在测试连接…'
                : (isEditingSameProvider ? '保存并验证连接' : '测试并连接华为云 OBS')),
          ),
        ]
        : [
          h('div', { key: 'od-grid', className: 'sw-cs-form-grid' },
            h('label', { className: 'sw-cs-field' },
              h('span', { className: 'sw-cs-lbl' }, 'Client ID（应用客户端 ID）'),
              h('input', {
                type: 'text',
                className: 'sw-in',
                placeholder: '例如：00000000-0000-0000-0000-000000000000',
                value: clientId,
                disabled: formLocked,
                onChange: (e: { target: { value: string } }) => setClientId(e.target.value),
              }),
            ),
            h('label', { className: 'sw-cs-field' },
              h('span', { className: 'sw-cs-lbl' }, '云端根目录（OneDrive 内文件夹名）'),
              h('input', {
                type: 'text',
                className: 'sw-in',
                placeholder: 'DSH-方案工作台',
                value: remoteRoot,
                disabled: formLocked,
                onChange: (e: { target: { value: string } }) => setRemoteRoot(e.target.value),
              }),
            ),
          ),
          h('label', { key: 'od-proxy', className: 'sw-cs-field' },
            h('span', { className: 'sw-cs-lbl' }, 'HTTP 代理（可选，如 http://127.0.0.1:7890）'),
            h('input', {
              type: 'text',
              className: 'sw-in',
              placeholder: '留空自动检测系统 HTTPS_PROXY / HTTP_PROXY 或直连',
              value: proxyUrl,
              disabled: formLocked,
              onChange: (e: { target: { value: string } }) => setProxyUrl(e.target.value),
            }),
          ),
          deviceFlow != null
            ? h('div', { key: 'od-device', className: 'sw-cs-device', role: 'status' },
              h('div', { className: 'sw-cs-device-h' }, '请在浏览器中输入以下 8 位设备码完成授权'),
              h('div', { className: 'sw-cs-code-row' },
                h('code', { className: 'sw-cs-code' }, deviceFlow.userCode),
                h('div', { className: 'sw-cs-code-acts' },
                  h('button', {
                    type: 'button',
                    className: 'sw-btn',
                    onClick: () => {
                      void copyText(deviceFlow.userCode).then((ok) => {
                        props.toast(ok ? '已复制设备码：' + deviceFlow.userCode : '复制失败，请手动选中复制')
                      })
                    },
                  }, '复制设备码'),
                  h('a', {
                    className: 'sw-btn pri sw-cs-linkbtn',
                    href: deviceFlow.verificationUri,
                    target: '_blank',
                    rel: 'noopener',
                  }, '打开微软授权页 ↗'),
                ),
              ),
              h('div', { className: 'sw-cs-poll-row' },
                h('span', { className: 'sw-cs-poll-hint' }, pollHint || '正在等待微软授权…'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  onClick: handleCancelAuth,
                }, '取消登录'),
              ),
            )
            : h('div', { key: 'od-acts', className: 'sw-cs-cfg-acts' },
              isEditingConnected
                ? h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: savingCfg || startingAuth,
                  onClick: () => { setEditingCfg(false); setFormProvider(provider); setErr('') },
                }, '取消')
                : null,
              isEditingSameProvider
                ? h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: savingCfg,
                  onClick: () => { void handleSaveConfig() },
                }, savingCfg ? '保存中…' : '保存设置')
                : h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: startingAuth || clientId.trim() === '',
                  onClick: () => { void handleStartAuth() },
                }, startingAuth ? '正在获取设备码…' : '连接 OneDrive'),
            ),
        ],
    )
  }

  const renderConnectedHeader = (): unknown => h('div', { className: 'sw-cs-conn-bar' },
    h('div', { className: 'sw-cs-acc' },
      h('span', { className: 'sw-cs-dot-ok', 'aria-hidden': 'true' }),
      h('div', { className: 'sw-cs-acc-info' },
        h('div', { className: 'sw-cs-acc-name' },
          h('span', { className: 'sw-cs-provider-badge' + (provider === 'huawei-obs' ? ' obs' : '') }, providerName),
          h('strong', null, account?.displayName || ('已连接 ' + providerName)),
          account?.email ? h('span', { className: 'sw-cs-acc-mail' }, account.email) : null,
        ),
        h('div', { className: 'sw-cs-acc-root' }, '云端目录：' + formatCloudRootDisplay(provider, remoteRoot, obsBucket)),
      ),
    ),
    h('div', { className: 'sw-cs-conn-acts' },
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: loadingOverview || revalidating || anyBusy,
        onClick: () => { void loadOverview({ forceRefresh: true, silent: false }) },
      }, loadingOverview || revalidating ? '刷新中…' : '刷新状态'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: anyBusy,
        onClick: () => {
          setEditingCfg((v) => {
            const next = !v
            if (next) {
              setFormProvider(provider)
              setGuideOpen(false)
            }
            return next
          })
        },
      }, editingCfg ? '收起设置' : '更改设置'),
      h('button', {
        type: 'button',
        className: 'sw-mini danger',
        disabled: anyBusy,
        onClick: () => { void handleLogout() },
      }, provider === 'huawei-obs' ? '断开连接' : '退出登录'),
    ),
  )

  const renderProjectRow = (item: ProjectOverviewItem): unknown => {
    const meta = STATUS_META[item.status] ?? STATUS_META.synced
    const cur = isCurrentProject(item)
    const pushing = busyKey === `proj:${item.projectName}:push`
    const pulling = busyKey === `proj:${item.projectName}:pull`
    const deleting = busyKey === `proj:${item.projectName}:delete`
    const canPush = item.projectDir != null
    const canPull = item.remoteVersion != null
    const canDeleteRemote = item.remoteVersion != null || item.status === 'remote_only'
    const verText =
      (item.localVersion != null ? `本机 v${item.localVersion}` : '本机暂无')
      + ' · '
      + (item.remoteVersion != null ? `云端 v${item.remoteVersion}` : '云端暂无')
    const timeParts: string[] = []
    if (item.lastSyncAt) timeParts.push('上次同步 ' + fmtShortTime(item.lastSyncAt))
    if (item.remoteUpdatedAt) {
      timeParts.push('云端更新 ' + fmtShortTime(item.remoteUpdatedAt) + (item.remoteDeviceName ? '（' + item.remoteDeviceName + '）' : ''))
    }

    return h('div', {
      key: item.projectName,
      className: 'sw-cs-item' + (cur ? ' current' : ''),
    },
      h('div', { className: 'sw-cs-item-main' },
        h('div', { className: 'sw-cs-item-top' },
          h('span', { className: 'sw-cs-item-name', title: item.displayName || item.projectName }, item.displayName || item.projectName),
          cur ? h('span', { className: 'sw-cs-cur-tag' }, '当前项目') : null,
          h('span', { className: 'sw-cs-pill ' + meta.cls }, meta.label),
        ),
        h('div', { className: 'sw-cs-meta' },
          h('span', { className: 'sw-cs-ver' }, verText),
          timeParts.length > 0 ? h('span', { className: 'sw-cs-time' }, timeParts.join(' · ')) : null,
        ),
      ),
      h('div', { className: 'sw-cs-acts' },
        h('button', {
          type: 'button',
          className: 'sw-btn sw-cs-actbtn' + (item.status === 'local_ahead' || item.status === 'local_only' ? ' pri' : ''),
          disabled: !canPush || anyBusy,
          title: canPush ? `增量推送变更文件到 ${providerName}` : '本机尚未拉取该项目',
          onClick: () => { void runProjectSync(item, 'push', false) },
        }, pushing ? '推送中…' : '推送 ↑'),
        h('button', {
          type: 'button',
          className: 'sw-btn sw-cs-actbtn' + (item.status === 'remote_ahead' || item.status === 'remote_only' ? ' pri' : ''),
          disabled: !canPull || anyBusy,
          title: canPull ? `从 ${providerName} 增量拉取最新内容到本机` : '云端尚无该项目',
          onClick: () => { void runProjectSync(item, 'pull', false) },
        }, pulling ? '拉取中…' : '拉取 ↓'),
        canDeleteRemote
          ? h('button', {
            type: 'button',
            className: 'sw-btn sw-cs-actbtn sw-cs-delbtn',
            disabled: anyBusy,
            title: provider === 'huawei-obs'
              ? (item.projectDir != null
                ? '仅删除华为云 OBS 云端备份对象，不影响本机项目文件'
                : '直接删除华为云 OBS 上残留的云端备份对象')
              : (item.projectDir != null
                ? '仅删除 OneDrive 云端备份（移入 OneDrive 回收站），不影响本机项目文件'
                : '删除 OneDrive 上残留的云端项目备份（移入 OneDrive 回收站）'),
            onClick: () => { setErr(''); setConfirmDeleteItem(item) },
          }, deleting ? '删除中…' : '删除云端')
          : null,
      ),
    )
  }

  const assetsOv = overview?.assets ?? null
  const assetsMeta = assetsOv != null ? (STATUS_META[assetsOv.status] ?? STATUS_META.synced) : null

  const renderProgressBanner = (): unknown => {
    if (syncProgress == null) return null
    const info = describeSyncProgress(syncProgress)
    return h('div', { className: 'sw-cs-prog', role: 'status', 'aria-live': 'polite' },
      h('div', { className: 'sw-cs-prog-top' },
        h('div', { className: 'sw-cs-prog-info' },
          h('span', { className: 'sw-cs-prog-title' }, info.title),
          h('span', { className: 'sw-cs-prog-status', title: info.statusText }, info.statusText),
        ),
        h('button', {
          type: 'button',
          className: 'sw-mini danger sw-cs-prog-cancel',
          disabled: cancellingSync || syncProgress.cancelling === true,
          onClick: () => { void handleCancelSync() },
        }, cancellingSync || syncProgress.cancelling ? '取消中…' : '取消'),
      ),
      h('div', { className: 'sw-cs-prog-track' },
        h('div', {
          className: 'sw-cs-prog-fill' + (info.indeterminate ? ' indet' : ''),
          style: info.indeterminate ? undefined : { width: `${info.pct}%` },
        }),
      ),
      h('div', { className: 'sw-cs-prog-hint' }, '关闭此窗口后，同步仍会在后台继续完成'),
    )
  }

  return h('div', null,
    h(Sheet, {
      title: '云同步',
      className: 'sw-cloudsync-sheet',
      headAction: h(InfoHelpButton, {
        title: '云同步说明',
        items: [
          '支持 Microsoft OneDrive 与华为云 OBS，按文件指纹秒级增量同步，桌面 / 平板 / 手机全端通用。',
          '开启自动同步后，打开项目自动拉取更新，改完停手 15 秒或 AI 跑完后静默推送，遇冲突暂停绝不覆盖。',
        ],
      }),
      onClose: handleClose,
    },
      h('div', { className: 'sw-cs-body' },
        err !== '' ? h('div', { className: 'sw-err sw-cs-err', role: 'alert' }, err) : null,
        renderProgressBanner(),

        // 顶部连接状态区
        h('section', { className: 'sw-cs-card sw-cs-conn' },
          loadingStatus
            ? h('div', { className: 'sw-cs-empty' }, '正在读取云同步连接状态…')
            : (connected
              ? [
                h('div', { key: 'conn-hd' }, renderConnectedHeader()),
                h('div', { key: 'conn-auto', className: 'sw-cs-autosync' },
                  h('div', { className: 'sw-cs-autosync-info' },
                    h('span', { className: 'sw-cs-autosync-title' }, '自动同步'),
                    h('span', { className: 'sw-cs-autosync-desc' }, '打开项目自动拉取更新 · 改完停手 15 秒或 AI 跑完后静默推送 · 遇冲突暂停绝不覆盖'),
                  ),
                  h('button', {
                    type: 'button',
                    role: 'switch',
                    'aria-checked': autoSync,
                    'aria-label': '自动同步开关',
                    className: 'sw-cs-switch' + (autoSync ? ' on' : ''),
                    disabled: savingAutoSync,
                    onClick: () => { void handleToggleAutoSync(!autoSync) },
                  },
                    h('span', { className: 'sw-cs-switch-thumb', 'aria-hidden': 'true' }),
                  ),
                ),
                editingCfg ? h('div', { key: 'conn-cfg', className: 'sw-cs-cfg-wrap' }, renderConfigForm(true)) : null,
              ]
              : renderConfigForm(false)),
        ),

        // 主体两块分区（已连接后展示）
        connected
          ? [
            // 区块一：项目同步
            h('section', { key: 'sec-projects', className: 'sw-cs-sec' },
              h('div', { className: 'sw-cs-sec-h' },
                h('div', { className: 'sw-cs-sec-t' }, '项目同步'),
                h('span', { className: 'sw-cs-sec-sub' },
                  loadingOverview && overview == null
                    ? '加载中…'
                    : (revalidating
                      ? `共 ${sortedProjects.length} 个项目 · 正在核对云端最新状态…`
                      : `共 ${sortedProjects.length} 个项目 · 仅传输变更文件`),
                ),
              ),
              loadingOverview && overview == null
                ? h('div', { className: 'sw-cs-empty' }, `正在比对本机与 ${providerName} 项目版本…`)
                : (sortedProjects.length === 0
                  ? h('div', { className: 'sw-cs-empty' }, '本机和云端均暂无项目，先在首页创建一个项目即可一键同步。')
                  : h('div', { className: 'sw-cs-list' }, sortedProjects.map((it) => renderProjectRow(it)))),
            ),

            // 区块二：全局资产库同步
            h('section', { key: 'sec-assets', className: 'sw-cs-sec' },
              h('div', { className: 'sw-cs-sec-h' },
                h('div', { className: 'sw-cs-sec-t' }, '全局资产库同步'),
                h('span', { className: 'sw-cs-sec-sub' }, '场景 / 节点 / 封面 / 格式 / 配套材料'),
              ),
              h('div', { className: 'sw-cs-card sw-cs-assets' },
                h('div', { className: 'sw-cs-assets-main' },
                  h('div', { className: 'sw-cs-item-top' },
                    h('span', { className: 'sw-cs-item-name' }, '跨项目共享资产库'),
                    assetsMeta != null ? h('span', { className: 'sw-cs-pill ' + assetsMeta.cls }, assetsMeta.label) : null,
                  ),
                  h('div', { className: 'sw-cs-meta' },
                    h('span', { className: 'sw-cs-ver' },
                      assetsOv != null
                        ? `本机 ${assetsOv.localFileCount} 个文件 · 云端 ${assetsOv.remoteFileCount} 个文件`
                        : '正在读取资产库统计…',
                    ),
                    assetsOv?.lastSyncAt
                      ? h('span', { className: 'sw-cs-time' }, '上次同步 ' + fmtShortTime(assetsOv.lastSyncAt))
                      : (assetsOv?.remoteUpdatedAt
                        ? h('span', { className: 'sw-cs-time' }, '云端更新 ' + fmtShortTime(assetsOv.remoteUpdatedAt))
                        : null),
                  ),
                  h('div', { className: 'sw-cs-assets-hint' }, '自动跳过本机缓存与临时文件，跨设备同步场景/模板一次搞定。'),
                ),
                h('div', { className: 'sw-cs-acts' },
                  h('button', {
                    type: 'button',
                    className: 'sw-btn sw-cs-actbtn',
                    disabled: anyBusy || loadingOverview,
                    onClick: () => { void runAssetsSync('push', false) },
                  }, busyKey === 'assets:push' ? '推送中…' : '推送资产库 ↑'),
                  h('button', {
                    type: 'button',
                    className: 'sw-btn sw-cs-actbtn',
                    disabled: anyBusy || loadingOverview || (assetsOv?.remoteVersion == null),
                    title: assetsOv?.remoteVersion == null ? '云端尚无全局资产库备份' : `从 ${providerName} 增量拉取全局资产库`,
                    onClick: () => { void runAssetsSync('pull', false) },
                  }, busyKey === 'assets:pull' ? '拉取中…' : '拉取资产库 ↓'),
                ),
              ),
            ),
          ]
          : null,
      ),
    ),

    // 409 冲突二次确认弹窗
    conflict != null
      ? h(ConfirmDialog, {
        title: '检测到版本冲突',
        sub: conflict.displayName + (conflict.action === 'push' ? ' · 推送确认' : ' · 拉取确认'),
        tone: 'danger',
        busy: anyBusy,
        cancelLabel: conflict.action === 'push' ? '取消，改为先拉取' : '取消，保留本地版本',
        confirmLabel: '仍要强制覆盖',
        onCancel: () => setConflict(null),
        onConfirm: () => { void handleForceConflict() },
        body: h('div', { className: 'sw-cs-conflict-body' },
          h('p', { className: 'sw-cs-conflict-desc' },
            conflict.reason === 'remote_newer'
              ? '云端版本比你上次同步时的基线更新（另一台设备可能刚推送过修改）。直接强制覆盖会丢弃云端较新改动，建议先取消并拉取核对。'
              : '本机存在尚未推送的新改动（本地版本高于上次同步基线）。直接强制拉取会覆盖本机未保存的云端差异，建议先取消或推送备份。',
          ),
          h('div', { className: 'sw-cs-conflict-grid' },
            h('div', { className: 'sw-cs-cf-cell' },
              h('span', { className: 'sw-cs-cf-l' }, '本地版本'),
              h('strong', { className: 'sw-cs-cf-v' }, 'v' + String(conflict.localVersion)),
            ),
            h('div', { className: 'sw-cs-cf-cell' },
              h('span', { className: 'sw-cs-cf-l' }, '云端版本'),
              h('strong', { className: 'sw-cs-cf-v' }, 'v' + String(conflict.remoteVersion)),
            ),
            h('div', { className: 'sw-cs-cf-cell' },
              h('span', { className: 'sw-cs-cf-l' }, '上次同步基线'),
              h('strong', { className: 'sw-cs-cf-v' }, 'v' + String(conflict.baseVersion)),
            ),
          ),
        ),
      })
      : null,

    // 删除云端项目备份二次确认弹窗
    confirmDeleteItem != null
      ? h(ConfirmDialog, {
        title: '删除云端项目备份',
        sub: (confirmDeleteItem.displayName || confirmDeleteItem.projectName)
          + (confirmDeleteItem.remoteVersion != null ? ' · 云端 v' + String(confirmDeleteItem.remoteVersion) : ''),
        tone: 'danger',
        busy: busyKey === `proj:${confirmDeleteItem.projectName}:delete`,
        cancelLabel: '取消',
        confirmLabel: '确认删除云端备份',
        onCancel: () => { if (!anyBusy) setConfirmDeleteItem(null) },
        onConfirm: () => { void runDeleteRemoteProject(confirmDeleteItem) },
        body: h('div', { className: 'sw-cs-conflict-body' },
          h('p', { className: 'sw-cs-conflict-desc' },
            formatDeleteRemoteNotice(
              provider,
              remoteRoot,
              confirmDeleteItem.projectName,
              confirmDeleteItem.projectDir != null,
              obsBucket,
            ),
          ),
        ),
      })
      : null,
  )
}
