/**
 * OneDrive 后端常驻自动同步服务（`adapter` 层，与 `cloudsync` 同层）。
 *
 * 解决前端 `useEffect` 同步的四个结构缺陷：
 *  1. 切换页面/返回首页/关掉页面不再丢失 15 秒防抖推送；
 *  2. 首页与后台自动拉取另一端新建/更新的项目与全局资产库；
 *  3. 全局单飞互斥：手动同步与后台自动同步不抢锁；
 *  4. 安全红线后端单点守死：AI 生成中绝不推拉、冲突绝不静默覆盖、本地删除不复活、卸载清全量定时器。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

import {
  type CloudProviderId,
  CloudSyncError,
  formatNetworkError,
  getCloudOverview,
  getCloudStatus,
  pullAssets,
  pullProject,
  pushAssets,
  pushProject,
  type FetchFn,
} from './cloudsync.js'
import { writeFileSyncRetry } from './fsretry.js'

export const CLOUD_DELETED_PROJECTS_FILE = 'cloud-deleted-projects.json'

export interface CloudSyncConflictItem {
  scope: 'project' | 'assets'
  name: string
  localVersion: number
  remoteVersion: number
  baseVersion: number
}

export interface CloudAutoSyncState {
  provider: CloudProviderId
  connected: boolean
  autoSync: boolean
  syncing: boolean
  currentAction: string | null
  lastSyncAt: string | null
  lastError: string | null
  pendingProjects: string[]
  pendingAssets: boolean
  conflicts: CloudSyncConflictItem[]
  lastPullSeq: number
  lastPulledProjects: string[]
  lastPullAssetsAt: string | null
  lastPushAt: string | null
  lastPushedSummary: string | null
}

export interface CloudSyncDaemonIntervals {
  /** 启动/登录/开启开关后延迟首次全盘同步（默认 3000ms） */
  startupDelayMs?: number
  /** 本地写入防抖推送延迟（默认 15000ms） */
  debouncePushMs?: number
  /** AI 运行中项目的复查间隔（默认 5000ms） */
  runningRecheckMs?: number
  /** AI 生成结束后延迟自动推送（默认 3000ms） */
  afterRunPushMs?: number
  /** 正常在线周期巡检间隔（默认 60000ms） */
  pollIntervalMs?: number
  /** 华为云 OBS 连续空闲（>= 3 轮无变更）时的周期巡检间隔（默认 180000ms，即 3 分钟） */
  obsIdlePollIntervalMs?: number
  /** 连续网络失败时的周期巡检退避阶梯（默认 [60s, 120s, 300s]） */
  pollBackoffMs?: readonly number[]
  /** 推送网络失败重试退避阶梯（默认 [15s, 30s, 60s]） */
  pushRetryDelaysMs?: readonly number[]
}

export interface CloudSyncDaemonOpts {
  stateDir: string
  dataRoot: string
  projectRoot: string
  isProjectRunning: (dir: string) => boolean
  isManualSyncBusy: () => boolean
  onProjectPulled?: (projectDir: string, projectName: string) => void
  onAssetsPulled?: () => void
  log?: (msg: string) => void
  fetchFn?: FetchFn
  /** 可选：云同步网络重试基础退避毫秒数（缺省 undefined 保持生产 300/800/1600ms 退避阶梯；单测可传 0 消除空等） */
  retryBaseDelayMs?: number
  autoStart?: boolean
  intervals?: CloudSyncDaemonIntervals
}

export interface ManualSyncClearInfo {
  scope: 'project' | 'assets'
  action: 'push' | 'pull' | 'delete_remote'
  name?: string
  projectDir?: string
}

export interface CloudSyncDaemon {
  getState(): CloudAutoSyncState
  syncAllCycle(): Promise<void>
  triggerSyncNow(): boolean
  flushPending(): Promise<void>
  notifyLocalProjectWrite(projectDir: string): void
  notifyLocalAssetsWrite(): void
  onProjectRenamedLocally(oldDir: string, oldName: string, newDir: string, newName: string): void
  markProjectDeletedLocally(projectName: string): void
  clearDeletedProject(projectName: string): void
  isProjectDeletedLocally(projectName: string): boolean
  onConfigChanged(): void
  onManualSyncResult(info: ManualSyncClearInfo): void
  beginManualSync(): void
  endManualSync(): void
  stop(): void
}

const DEFAULT_STARTUP_DELAY_MS = 3_000
const DEFAULT_DEBOUNCE_PUSH_MS = 15_000
const DEFAULT_RUNNING_RECHECK_MS = 5_000
const DEFAULT_AFTER_RUN_PUSH_MS = 3_000
const DEFAULT_POLL_INTERVAL_MS = 60_000
const DEFAULT_OBS_IDLE_POLL_INTERVAL_MS = 180_000
const OBS_IDLE_POLL_THRESHOLD = 3
const DEFAULT_POLL_BACKOFF_MS = [60_000, 120_000, 300_000] as const
const DEFAULT_PUSH_RETRY_DELAYS_MS = [15_000, 30_000, 60_000] as const

function normDir(p: string): string {
  const r = resolve(p)
  return r.length > 1 ? r.replace(/[\\/]+$/, '') : r
}

function dirKey(p: string): string {
  const n = normDir(p)
  return process.platform === 'win32' ? n.toLowerCase() : n
}

function nameKey(name: string): string {
  return process.platform === 'win32' ? name.trim().toLowerCase() : name.trim()
}

function errMessage(e: unknown): string {
  if (e instanceof CloudSyncError) return e.message
  if (e instanceof Error && e.message.trim() !== '') return formatNetworkError(e)
  return String(e || '自动同步失败')
}

const LEGACY_ONEDRIVE_DELETED_SCOPE = 'onedrive'
const CIRCUIT_BREAKER_THRESHOLD = 3

/** 按当前激活云存储目标计算 `cloud-deleted-projects.json` 隔离作用域键 */
export function cloudTargetScopeKeyOf(status: {
  provider?: CloudProviderId | null
  remoteRoot?: string | null
  obs?: { endpoint?: string | null; bucket?: string | null } | null
  hwDrive?: { clientId?: string | null } | null
}): string {
  const root = typeof status.remoteRoot === 'string' && status.remoteRoot.trim() !== ''
    ? status.remoteRoot.trim()
    : 'DSH-方案工作台'
  if (status.provider === 'huawei-obs') {
    const ep = typeof status.obs?.endpoint === 'string' ? status.obs.endpoint.trim().toLowerCase() : ''
    const bucket = typeof status.obs?.bucket === 'string' ? status.obs.bucket.trim() : ''
    return `huawei-obs::${ep}::${bucket}::${root}`
  }
  if (status.provider === 'huawei-drive') {
    const cid = typeof status.hwDrive?.clientId === 'string' ? status.hwDrive.clientId.trim() : ''
    return `huawei-drive::${cid}::${root}`
  }
  return `onedrive::${root}`
}

function isImmediateAbortError(e: unknown): boolean {
  return e instanceof CloudSyncError && (e.code === 'CLOUD_NOT_CONNECTED' || e.code === 'SYNC_ABORTED')
}

function circuitBreakerKindOf(e: unknown): 'NETWORK_ERROR' | 'CLOUD_AUTH_EXPIRED' | null {
  if (e instanceof CloudSyncError) {
    if (e.code === 'NETWORK_ERROR') return 'NETWORK_ERROR'
    if (e.code === 'CLOUD_AUTH_EXPIRED') return 'CLOUD_AUTH_EXPIRED'
    return null
  }
  return 'NETWORK_ERROR'
}

function readDeletedProjectScopes(file: string): Map<string, Set<string>> {
  const scopes = new Map<string, Set<string>>()
  if (!existsSync(file)) return scopes
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(raw)) {
      const legacy = new Set<string>()
      for (const item of raw) {
        if (typeof item === 'string' && item.trim() !== '') legacy.add(item.trim())
      }
      if (legacy.size > 0) scopes.set(LEGACY_ONEDRIVE_DELETED_SCOPE, legacy)
      return scopes
    }
    if (raw != null && typeof raw === 'object') {
      const rec = raw as { scopes?: unknown; projects?: unknown }
      if (rec.scopes != null && typeof rec.scopes === 'object' && !Array.isArray(rec.scopes)) {
        for (const [k, v] of Object.entries(rec.scopes as Record<string, unknown>)) {
          if (k.trim() === '' || !Array.isArray(v)) continue
          const set = new Set<string>()
          for (const item of v) {
            if (typeof item === 'string' && item.trim() !== '') set.add(item.trim())
          }
          if (set.size > 0) scopes.set(k, set)
        }
        return scopes
      }
      if (Array.isArray(rec.projects)) {
        const legacy = new Set<string>()
        for (const item of rec.projects) {
          if (typeof item === 'string' && item.trim() !== '') legacy.add(item.trim())
        }
        if (legacy.size > 0) scopes.set(LEGACY_ONEDRIVE_DELETED_SCOPE, legacy)
      }
    }
  } catch { /* 损坏文件按空列表处理，不阻断服务 */ }
  return scopes
}

function writeDeletedProjectScopes(
  file: string,
  dir: string,
  scopes: Map<string, Set<string>>,
  activeScopeKey: string,
): void {
  try {
    mkdirSync(dir, { recursive: true })
    const serialized: Record<string, string[]> = {}
    for (const key of [...scopes.keys()].sort()) {
      const set = scopes.get(key)
      if (set == null || set.size === 0) continue
      serialized[key] = [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'))
    }
    const activeNames = new Set<string>()
    for (const item of scopes.get(activeScopeKey) ?? []) activeNames.add(item)
    if (activeScopeKey.startsWith('onedrive::')) {
      for (const item of scopes.get(LEGACY_ONEDRIVE_DELETED_SCOPE) ?? []) activeNames.add(item)
    }
    const activeSorted = [...activeNames].sort((a, b) => a.localeCompare(b, 'zh-CN'))
    writeFileSyncRetry(file, JSON.stringify({
      scopes: serialized,
      projects: activeSorted,
      updatedAt: new Date().toISOString(),
    }, null, 2) + '\n', 'utf8')
  } catch { /* 落盘失败不抛异常影响主请求 */ }
}

function summarizePush(projects: string[], assetsPushed: boolean): string | null {
  const parts: string[] = []
  if (projects.length === 1) parts.push(projects[0])
  else if (projects.length > 1) parts.push(`${projects[0]} 等 ${projects.length} 个项目`)
  if (assetsPushed) parts.push('全局资产库')
  return parts.length > 0 ? parts.join(' + ') : null
}

export function createCloudSyncDaemon(opts: CloudSyncDaemonOpts): CloudSyncDaemon {
  const autoStart = opts.autoStart !== false
  const startupDelayMs = opts.intervals?.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS
  const debouncePushMs = opts.intervals?.debouncePushMs ?? DEFAULT_DEBOUNCE_PUSH_MS
  const runningRecheckMs = opts.intervals?.runningRecheckMs ?? DEFAULT_RUNNING_RECHECK_MS
  const afterRunPushMs = opts.intervals?.afterRunPushMs ?? DEFAULT_AFTER_RUN_PUSH_MS
  const pollIntervalMs = opts.intervals?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const obsIdlePollIntervalMs = opts.intervals?.obsIdlePollIntervalMs
    ?? (opts.intervals?.pollIntervalMs != null
      ? Math.max(pollIntervalMs, pollIntervalMs * 3)
      : DEFAULT_OBS_IDLE_POLL_INTERVAL_MS)
  const pollBackoffMs: readonly number[] = opts.intervals?.pollBackoffMs != null && opts.intervals.pollBackoffMs.length > 0
    ? opts.intervals.pollBackoffMs
    : (opts.intervals?.pollIntervalMs != null
      ? [pollIntervalMs, pollIntervalMs * 2, pollIntervalMs * 5]
      : DEFAULT_POLL_BACKOFF_MS)
  const pushRetryDelaysMs: readonly number[] = opts.intervals?.pushRetryDelaysMs != null
    ? opts.intervals.pushRetryDelaysMs
    : DEFAULT_PUSH_RETRY_DELAYS_MS

  const deletedFile = join(opts.stateDir, CLOUD_DELETED_PROJECTS_FILE)
  const deletedScopes = readDeletedProjectScopes(deletedFile)

  let stopped = false
  let manualSyncCount = 0
  let syncing = false
  let currentAction: string | null = null
  let lastSyncAt: string | null = null
  let lastError: string | null = null
  let lastPullSeq = 0
  let lastPulledProjects: string[] = []
  let lastPullAssetsAt: string | null = null
  let lastPushAt: string | null = null
  let lastPushedSummary: string | null = null

  /** key(normDir) -> { dir, name } */
  const pendingProjects = new Map<string, { dir: string; name: string }>()
  /** 正在等待 AI 运行结束的项目 dirKey */
  const waitingRunKeys = new Set<string>()
  let pendingAssets = false
  let conflicts: CloudSyncConflictItem[] = []

  let consecutivePollFailures = 0
  let consecutiveIdlePolls = 0
  let pushRetryCount = 0
  let recheckPendingAfterCycle = false

  let startupTimer: ReturnType<typeof setTimeout> | null = null
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let runningRecheckTimer: ReturnType<typeof setTimeout> | null = null
  let afterRunTimer: ReturnType<typeof setTimeout> | null = null
  let pushRetryTimer: ReturnType<typeof setTimeout> | null = null
  let manualWaitTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (t: ReturnType<typeof setTimeout> | null): null => {
    if (t != null) clearTimeout(t)
    return null
  }

  const clearAllTimers = (): void => {
    startupTimer = clearTimer(startupTimer)
    pollTimer = clearTimer(pollTimer)
    debounceTimer = clearTimer(debounceTimer)
    runningRecheckTimer = clearTimer(runningRecheckTimer)
    afterRunTimer = clearTimer(afterRunTimer)
    pushRetryTimer = clearTimer(pushRetryTimer)
    manualWaitTimer = clearTimer(manualWaitTimer)
  }

  const readStatus = (): { provider: CloudProviderId; connected: boolean; autoSync: boolean; scopeKey: string } => {
    try {
      const st = getCloudStatus(opts.stateDir)
      const nextProvider: CloudProviderId = st.provider === 'huawei-obs'
        ? 'huawei-obs'
        : (st.provider === 'huawei-drive' ? 'huawei-drive' : 'onedrive')
      return {
        provider: nextProvider,
        connected: st.connected === true,
        autoSync: st.autoSync !== false,
        scopeKey: cloudTargetScopeKeyOf({ ...st, provider: nextProvider }),
      }
    } catch {
      return { provider: 'onedrive', connected: false, autoSync: true, scopeKey: cloudTargetScopeKeyOf({ provider: 'onedrive' }) }
    }
  }

  let { provider, connected, autoSync, scopeKey } = readStatus()

  const isManualBusy = (): boolean => manualSyncCount > 0 || opts.isManualSyncBusy()

  const getDeletedScopeKeys = (activeScope: string): string[] => (
    activeScope.startsWith('onedrive::')
      ? [activeScope, LEGACY_ONEDRIVE_DELETED_SCOPE]
      : [activeScope]
  )

  const isDeletedName = (name: string, scopeOverride?: string): boolean => {
    const want = nameKey(name)
    if (want === '') return false
    const activeScope = scopeOverride ?? readStatus().scopeKey
    for (const sk of getDeletedScopeKeys(activeScope)) {
      const set = deletedScopes.get(sk)
      if (set == null) continue
      for (const item of set) {
        if (nameKey(item) === want) return true
      }
    }
    return false
  }

  const upsertConflict = (item: CloudSyncConflictItem): void => {
    const idx = conflicts.findIndex((c) => c.scope === item.scope && nameKey(c.name) === nameKey(item.name))
    if (idx >= 0) conflicts[idx] = item
    else conflicts.push(item)
  }

  const removeConflict = (scope: 'project' | 'assets', name?: string): void => {
    if (scope === 'assets') {
      conflicts = conflicts.filter((c) => c.scope !== 'assets')
      return
    }
    if (name == null || name.trim() === '') return
    const want = nameKey(name)
    conflicts = conflicts.filter((c) => !(c.scope === 'project' && nameKey(c.name) === want))
  }

  const hasConflict = (scope: 'project' | 'assets', name?: string): boolean => {
    if (scope === 'assets') return conflicts.some((c) => c.scope === 'assets')
    if (name == null || name.trim() === '') return false
    const want = nameKey(name)
    return conflicts.some((c) => c.scope === 'project' && nameKey(c.name) === want)
  }

  const removePendingProject = (projectDir?: string, projectName?: string): void => {
    if (projectDir != null && projectDir.trim() !== '') {
      const k = dirKey(projectDir)
      pendingProjects.delete(k)
      waitingRunKeys.delete(k)
    }
    if (projectName != null && projectName.trim() !== '') {
      const want = nameKey(projectName)
      for (const [k, entry] of pendingProjects.entries()) {
        if (nameKey(entry.name) === want) {
          pendingProjects.delete(k)
          waitingRunKeys.delete(k)
        }
      }
    }
  }

  const runSafely = (task: () => Promise<void>): void => {
    try {
      void task().catch((e) => {
        lastError = errMessage(e)
        opts.log?.('cloudsync-daemon unexpected error: ' + lastError)
      })
    } catch (e) {
      lastError = errMessage(e)
      opts.log?.('cloudsync-daemon unexpected error: ' + lastError)
    }
  }

  const scheduleNextPoll = (): void => {
    pollTimer = clearTimer(pollTimer)
    if (stopped || !autoStart) return
    const st = readStatus()
    provider = st.provider
    connected = st.connected
    autoSync = st.autoSync
    if (!connected || !autoSync) return
    let delay: number
    if (consecutivePollFailures > 0) {
      const idx = Math.min(consecutivePollFailures, pollBackoffMs.length - 1)
      delay = pollBackoffMs[idx] ?? pollIntervalMs
    } else if (provider === 'huawei-obs' && consecutiveIdlePolls >= OBS_IDLE_POLL_THRESHOLD) {
      delay = obsIdlePollIntervalMs
    } else {
      delay = pollBackoffMs[0] ?? pollIntervalMs
    }
    pollTimer = setTimeout(() => {
      pollTimer = null
      runSafely(syncAllCycle)
    }, Math.max(10, delay))
  }

  const resetIdlePollBackoff = (reschedule = false): void => {
    const wasBackedOff = consecutiveIdlePolls >= OBS_IDLE_POLL_THRESHOLD
    consecutiveIdlePolls = 0
    if (reschedule && wasBackedOff && pollTimer != null && !stopped && autoStart && !syncing) {
      scheduleNextPoll()
    }
  }

  const scheduleRunningRecheck = (): void => {
    if (stopped || runningRecheckTimer != null || waitingRunKeys.size === 0) return
    runningRecheckTimer = setTimeout(() => {
      runningRecheckTimer = null
      if (stopped) return
      let anyFinished = false
      for (const key of [...waitingRunKeys]) {
        const entry = pendingProjects.get(key)
        if (entry == null) {
          waitingRunKeys.delete(key)
          continue
        }
        if (!opts.isProjectRunning(entry.dir)) {
          waitingRunKeys.delete(key)
          anyFinished = true
        }
      }
      if (anyFinished) {
        afterRunTimer = clearTimer(afterRunTimer)
        afterRunTimer = setTimeout(() => {
          afterRunTimer = null
          runSafely(flushPending)
        }, Math.max(0, afterRunPushMs))
      }
      if (waitingRunKeys.size > 0) {
        scheduleRunningRecheck()
      }
    }, Math.max(10, runningRecheckMs))
  }

  const scheduleDebouncePush = (): void => {
    if (stopped) return
    pushRetryTimer = clearTimer(pushRetryTimer)
    debounceTimer = clearTimer(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      runSafely(flushPending)
    }, Math.max(0, debouncePushMs))
  }

  const scheduleManualWaitFlush = (): void => {
    if (stopped || manualWaitTimer != null) return
    manualWaitTimer = setTimeout(() => {
      manualWaitTimer = null
      runSafely(flushPending)
    }, Math.max(10, Math.min(runningRecheckMs, 3_000)))
  }

  const syncAllCycle = async (cycleOpts?: { forceManualTrigger?: boolean }): Promise<void> => {
    if (stopped) return
    const st = readStatus()
    provider = st.provider
    connected = st.connected
    autoSync = st.autoSync
    scopeKey = st.scopeKey
    if (!connected || (!autoSync && cycleOpts?.forceManualTrigger !== true)) return
    if (isManualBusy() || syncing) {
      if (autoStart) scheduleNextPoll()
      return
    }

    syncing = true
    currentAction = '正在扫描云端与本地状态…'
    const pulledNames: string[] = []
    const pushedNames: string[] = []
    let assetsPulled = false
    let assetsPushed = false
    const nextConflicts: CloudSyncConflictItem[] = []
    const partialErrors: string[] = []
    let partialError: string | null = null
    let abortedEarly = false
    let circuitBroken = false
    let consecutiveFatalKind: 'NETWORK_ERROR' | 'CLOUD_AUTH_EXPIRED' | null = null
    let consecutiveFatalCount = 0

    const recordScopedError = (label: string, e: unknown, countForBreaker: boolean): boolean => {
      if (isImmediateAbortError(e)) throw e
      partialErrors.push(`「${label}」同步失败：${errMessage(e)}`)
      partialError = partialErrors.length === 1
        ? partialErrors[0]
        : `${partialErrors[0]}（本轮共 ${partialErrors.length} 项失败）`
      if (!countForBreaker) return false
      const kind = circuitBreakerKindOf(e)
      if (kind != null) {
        if (kind === consecutiveFatalKind) {
          consecutiveFatalCount += 1
        } else {
          consecutiveFatalKind = kind
          consecutiveFatalCount = 1
        }
        if (consecutiveFatalCount >= CIRCUIT_BREAKER_THRESHOLD) {
          circuitBroken = true
          abortedEarly = true
          return true
        }
      } else {
        consecutiveFatalKind = null
        consecutiveFatalCount = 0
      }
      return false
    }

    const resetBreaker = (): void => {
      consecutiveFatalKind = null
      consecutiveFatalCount = 0
    }

    try {
      const overview = await getCloudOverview({
        stateDir: opts.stateDir,
        dataRoot: opts.dataRoot,
        projectRoot: opts.projectRoot,
        fetchFn: opts.fetchFn,
        retryBaseDelayMs: opts.retryBaseDelayMs,
      })

      // 1. 全局资产库自动同步
      if (!stopped && !isManualBusy()) {
        const a = overview.assets
        if (a.status === 'conflict') {
          nextConflicts.push({
            scope: 'assets',
            name: '全局资产库',
            localVersion: a.localVersion ?? 0,
            remoteVersion: a.remoteVersion ?? 0,
            baseVersion: a.localVersion ?? 0,
          })
          pendingAssets = false
        } else if (a.status === 'remote_ahead' || a.status === 'remote_only') {
          currentAction = '正在拉取全局资产库…'
          try {
            const res = await pullAssets({
              stateDir: opts.stateDir,
              dataRoot: opts.dataRoot,
              force: false,
              fetchFn: opts.fetchFn,
              retryBaseDelayMs: opts.retryBaseDelayMs,
            })
            if (!res.ok) {
              nextConflicts.push({
                scope: 'assets',
                name: '全局资产库',
                localVersion: res.localVersion,
                remoteVersion: res.remoteVersion,
                baseVersion: res.baseVersion,
              })
            } else {
              assetsPulled = true
              pendingAssets = false
              lastPullAssetsAt = new Date().toISOString()
              try { opts.onAssetsPulled?.() } catch { /* ignore */ }
            }
          } catch (e) {
            recordScopedError('全局资产库', e, false)
          }
        } else if (a.status === 'local_ahead' || a.status === 'local_only') {
          if (a.localFileCount > 0) {
            currentAction = '正在推送全局资产库…'
            try {
              const res = await pushAssets({
                stateDir: opts.stateDir,
                dataRoot: opts.dataRoot,
                force: false,
                fetchFn: opts.fetchFn,
                retryBaseDelayMs: opts.retryBaseDelayMs,
              })
              if (!res.ok) {
                nextConflicts.push({
                  scope: 'assets',
                  name: '全局资产库',
                  localVersion: res.localVersion,
                  remoteVersion: res.remoteVersion,
                  baseVersion: res.baseVersion,
                })
              } else {
                assetsPushed = true
                pendingAssets = false
              }
            } catch (e) {
              recordScopedError('全局资产库', e, false)
            }
          }
        } else {
          pendingAssets = false
        }
      } else {
        abortedEarly = true
      }

      // 2. 全部项目自动推拉（先收集待补改名的旧项目名并优先推送补救，防止旧名被 remote_only 复活拉回）
      const pendingRenameOldNames = new Set<string>()
      for (const p of overview.projects) {
        const from = typeof p.pendingRemoteRenameFrom === 'string' ? p.pendingRemoteRenameFrom.trim() : ''
        if (from !== '' && nameKey(from) !== nameKey(p.projectName)) {
          pendingRenameOldNames.add(nameKey(from))
        }
      }
      const orderedProjects = [
        ...overview.projects.filter((p) => typeof p.pendingRemoteRenameFrom === 'string' && p.pendingRemoteRenameFrom.trim() !== ''),
        ...overview.projects.filter((p) => typeof p.pendingRemoteRenameFrom !== 'string' || p.pendingRemoteRenameFrom.trim() === ''),
      ]
      for (const item of orderedProjects) {
        if (stopped || isManualBusy()) {
          abortedEarly = true
          break
        }
        const targetDir = item.projectDir ?? join(opts.projectRoot, item.projectName)
        if (opts.isProjectRunning(targetDir)) {
          // AI 生成中严禁推拉；若此前有冲突则保留，避免误清
          const existing = conflicts.find((c) => c.scope === 'project' && nameKey(c.name) === nameKey(item.projectName))
          if (existing != null) nextConflicts.push(existing)
          continue
        }

        if (item.status === 'conflict') {
          nextConflicts.push({
            scope: 'project',
            name: item.projectName,
            localVersion: item.localVersion ?? 0,
            remoteVersion: item.remoteVersion ?? 0,
            baseVersion: item.baseVersion ?? 0,
          })
          removePendingProject(targetDir, item.projectName)
          continue
        }

        if (item.status === 'remote_ahead') {
          currentAction = '正在拉取项目：' + item.projectName
          try {
            const res = await pullProject({
              stateDir: opts.stateDir,
              projectRoot: opts.projectRoot,
              projectName: item.projectName,
              force: false,
              fetchFn: opts.fetchFn,
              retryBaseDelayMs: opts.retryBaseDelayMs,
            })
            resetBreaker()
            if (!res.ok) {
              nextConflicts.push({
                scope: 'project',
                name: item.projectName,
                localVersion: res.localVersion,
                remoteVersion: res.remoteVersion,
                baseVersion: res.baseVersion,
              })
            } else {
              pulledNames.push(res.projectName)
              removePendingProject(res.projectDir, res.projectName)
              try { opts.onProjectPulled?.(res.projectDir, res.projectName) } catch { /* ignore */ }
            }
          } catch (e) {
            if (recordScopedError(item.projectName, e, true)) break
          }
          continue
        }

        if (item.status === 'remote_only') {
          if (isDeletedName(item.projectName, scopeKey) || pendingRenameOldNames.has(nameKey(item.projectName))) {
            // 防删除/改名复活：本地主动删除或已被重命名认领的旧项目名绝不自动拉回
            continue
          }
          currentAction = '正在拉取云端新项目：' + item.projectName
          try {
            const res = await pullProject({
              stateDir: opts.stateDir,
              projectRoot: opts.projectRoot,
              projectName: item.projectName,
              force: false,
              fetchFn: opts.fetchFn,
              retryBaseDelayMs: opts.retryBaseDelayMs,
            })
            resetBreaker()
            if (!res.ok) {
              nextConflicts.push({
                scope: 'project',
                name: item.projectName,
                localVersion: res.localVersion,
                remoteVersion: res.remoteVersion,
                baseVersion: res.baseVersion,
              })
            } else {
              pulledNames.push(res.projectName)
              removePendingProject(res.projectDir, res.projectName)
              try { opts.onProjectPulled?.(res.projectDir, res.projectName) } catch { /* ignore */ }
            }
          } catch (e) {
            if (recordScopedError(item.projectName, e, true)) break
          }
          continue
        }

        if (item.status === 'local_ahead' || item.status === 'local_only') {
          // 若用户主动删除了当前云目标上的云端备份且本机尚未发生新改动/手动重推，避免后台巡检立即静默重新上传
          if (item.status === 'local_only' && isDeletedName(item.projectName, scopeKey)) continue
          if (item.projectDir == null || !existsSync(item.projectDir)) continue
          currentAction = '正在推送项目：' + item.projectName
          try {
            const res = await pushProject({
              stateDir: opts.stateDir,
              projectDir: item.projectDir,
              projectName: item.projectName,
              force: false,
              fetchFn: opts.fetchFn,
              retryBaseDelayMs: opts.retryBaseDelayMs,
            })
            resetBreaker()
            if (!res.ok) {
              nextConflicts.push({
                scope: 'project',
                name: item.projectName,
                localVersion: res.localVersion,
                remoteVersion: res.remoteVersion,
                baseVersion: res.baseVersion,
              })
              removePendingProject(item.projectDir, item.projectName)
            } else {
              pushedNames.push(res.projectName)
              removePendingProject(item.projectDir, item.projectName)
            }
          } catch (e) {
            if (recordScopedError(item.projectName, e, true)) break
          }
          continue
        }

        // synced
        removePendingProject(targetDir, item.projectName)
      }

      const prevConflictsSig = conflicts
        .map((c) => `${c.scope}:${c.name}:${c.localVersion}:${c.remoteVersion}:${c.baseVersion}`)
        .sort()
        .join('|')
      if (!abortedEarly) {
        conflicts = nextConflicts
      } else {
        for (const c of nextConflicts) upsertConflict(c)
      }
      const nextConflictsSig = conflicts
        .map((c) => `${c.scope}:${c.name}:${c.localVersion}:${c.remoteVersion}:${c.baseVersion}`)
        .sort()
        .join('|')

      const nowIso = new Date().toISOString()
      lastSyncAt = nowIso
      lastError = partialError
      const anySucceeded = pulledNames.length > 0 || pushedNames.length > 0 || assetsPulled || assetsPushed
      if (circuitBroken && !anySucceeded) {
        consecutivePollFailures += 1
      } else {
        consecutivePollFailures = 0
      }

      const hadActivity = pulledNames.length > 0
        || pushedNames.length > 0
        || assetsPulled
        || assetsPushed
        || nextConflictsSig !== prevConflictsSig
        || partialError != null
        || abortedEarly
      if (st.provider === 'huawei-obs' && !hadActivity) {
        consecutiveIdlePolls += 1
      } else {
        consecutiveIdlePolls = 0
      }

      if (pulledNames.length > 0 || assetsPulled) {
        lastPullSeq += 1
        lastPulledProjects = pulledNames
      }
      if (pushedNames.length > 0 || assetsPushed) {
        lastPushAt = nowIso
        lastPushedSummary = summarizePush(pushedNames, assetsPushed)
      }
      if (pulledNames.length > 0 || pushedNames.length > 0 || assetsPulled || assetsPushed) {
        opts.log?.(
          `cloudsync-daemon cycle: pulled=[${pulledNames.join(',')}] pushed=[${pushedNames.join(',')}] assets=${assetsPulled ? 'pull' : (assetsPushed ? 'push' : 'idle')} conflicts=${conflicts.length}`,
        )
      }
    } catch (e) {
      lastError = errMessage(e)
      consecutivePollFailures += 1
      consecutiveIdlePolls = 0
      opts.log?.('cloudsync-daemon cycle failed: ' + lastError)
    } finally {
      syncing = false
      currentAction = null
      if (autoStart) scheduleNextPoll()
      if (!stopped && recheckPendingAfterCycle && (pendingProjects.size > 0 || pendingAssets)) {
        recheckPendingAfterCycle = false
        scheduleDebouncePush()
      }
    }
  }

  const flushPending = async (): Promise<void> => {
    let enteredSyncing = false
    let hasRunning = false
    try {
      if (stopped) return
      const st = readStatus()
      connected = st.connected
      autoSync = st.autoSync
      if (!connected || !autoSync) return
      if (pendingProjects.size === 0 && !pendingAssets) return

      if (isManualBusy()) {
        scheduleManualWaitFlush()
        return
      }
      if (syncing) {
        recheckPendingAfterCycle = true
        return
      }

      const readyProjects: Array<{ key: string; dir: string; name: string }> = []
      for (const [key, entry] of [...pendingProjects.entries()]) {
        if (!existsSync(entry.dir)) {
          pendingProjects.delete(key)
          waitingRunKeys.delete(key)
          continue
        }
        if (hasConflict('project', entry.name)) {
          pendingProjects.delete(key)
          waitingRunKeys.delete(key)
          continue
        }
        if (opts.isProjectRunning(entry.dir)) {
          waitingRunKeys.add(key)
          hasRunning = true
          continue
        }
        waitingRunKeys.delete(key)
        readyProjects.push({ key, dir: entry.dir, name: entry.name })
      }

      const shouldPushAssets = pendingAssets && !hasConflict('assets')
      if (pendingAssets && hasConflict('assets')) {
        pendingAssets = false
      }

      if (readyProjects.length === 0 && !shouldPushAssets) {
        return
      }

      syncing = true
      enteredSyncing = true
      const pushedNames: string[] = []
      let assetsPushed = false
      let hadError = false
      let errText: string | null = null

      for (const item of readyProjects) {
        if (stopped || isManualBusy()) {
          if (!stopped && isManualBusy()) scheduleManualWaitFlush()
          break
        }
        if (opts.isProjectRunning(item.dir)) {
          waitingRunKeys.add(item.key)
          hasRunning = true
          continue
        }
        currentAction = '正在自动推送项目：' + item.name
        try {
          const res = await pushProject({
            stateDir: opts.stateDir,
            projectDir: item.dir,
            projectName: item.name,
            force: false,
            fetchFn: opts.fetchFn,
            retryBaseDelayMs: opts.retryBaseDelayMs,
          })
          if (!res.ok) {
            pendingProjects.delete(item.key)
            waitingRunKeys.delete(item.key)
            upsertConflict({
              scope: 'project',
              name: item.name,
              localVersion: res.localVersion,
              remoteVersion: res.remoteVersion,
              baseVersion: res.baseVersion,
            })
          } else {
            pendingProjects.delete(item.key)
            waitingRunKeys.delete(item.key)
            removeConflict('project', item.name)
            pushedNames.push(res.projectName)
          }
        } catch (e) {
          hadError = true
          errText = errMessage(e)
        }
      }

      if (shouldPushAssets && !stopped && !isManualBusy()) {
        currentAction = '正在自动推送全局资产库…'
        try {
          const res = await pushAssets({
            stateDir: opts.stateDir,
            dataRoot: opts.dataRoot,
            force: false,
            fetchFn: opts.fetchFn,
            retryBaseDelayMs: opts.retryBaseDelayMs,
          })
          if (!res.ok) {
            pendingAssets = false
            upsertConflict({
              scope: 'assets',
              name: '全局资产库',
              localVersion: res.localVersion,
              remoteVersion: res.remoteVersion,
              baseVersion: res.baseVersion,
            })
          } else {
            pendingAssets = false
            removeConflict('assets')
            assetsPushed = true
          }
        } catch (e) {
          hadError = true
          errText = errMessage(e)
        }
      }

      const nowIso = new Date().toISOString()
      if (pushedNames.length > 0 || assetsPushed) {
        lastSyncAt = nowIso
        lastPushAt = nowIso
        lastPushedSummary = summarizePush(pushedNames, assetsPushed)
        resetIdlePollBackoff(true)
      }
      if (hadError) {
        lastError = errText
        if (!stopped && pushRetryCount < pushRetryDelaysMs.length && (pendingProjects.size > 0 || pendingAssets)) {
          const delay = pushRetryDelaysMs[pushRetryCount] ?? pushRetryDelaysMs[pushRetryDelaysMs.length - 1]
          pushRetryCount += 1
          pushRetryTimer = clearTimer(pushRetryTimer)
          pushRetryTimer = setTimeout(() => {
            pushRetryTimer = null
            runSafely(flushPending)
          }, Math.max(10, delay))
        }
      } else {
        lastError = null
        pushRetryCount = 0
      }
    } catch (e) {
      lastError = errMessage(e)
      opts.log?.('cloudsync-daemon flushPending failed: ' + lastError)
    } finally {
      if (enteredSyncing) {
        syncing = false
        currentAction = null
      }
      if (hasRunning && !stopped) scheduleRunningRecheck()
    }
  }

  const notifyLocalProjectWrite = (projectDir: string): void => {
    if (stopped) return
    const raw = typeof projectDir === 'string' ? projectDir.trim() : ''
    if (raw === '') return
    const dir = normDir(raw)
    const key = dirKey(dir)
    const name = basename(dir)
    if (name === '') return
    // 新建/编辑同名项目时自动移出已删忽略名单
    if (isDeletedName(name)) clearDeletedProject(name)
    pendingProjects.set(key, { dir, name })
    pushRetryCount = 0
    resetIdlePollBackoff(true)

    const st = readStatus()
    connected = st.connected
    autoSync = st.autoSync
    if (!connected || !autoSync) return

    if (opts.isProjectRunning(dir)) {
      waitingRunKeys.add(key)
      scheduleRunningRecheck()
      return
    }
    scheduleDebouncePush()
  }

  const notifyLocalAssetsWrite = (): void => {
    if (stopped) return
    pendingAssets = true
    pushRetryCount = 0
    resetIdlePollBackoff(true)

    const st = readStatus()
    connected = st.connected
    autoSync = st.autoSync
    if (!connected || !autoSync) return
    scheduleDebouncePush()
  }

  const onProjectRenamedLocally = (oldDir: string, oldName: string, newDir: string, newName: string): void => {
    if (stopped) return
    removePendingProject(oldDir, oldName)
    removeConflict('project', oldName)
    const cleanOld = typeof oldName === 'string' ? oldName.trim() : ''
    const cleanNew = typeof newName === 'string' ? newName.trim() : ''
    if (cleanOld !== '' && nameKey(cleanOld) !== nameKey(cleanNew)) {
      // 防改名复活：云端改名暂未生效或他端残留旧目录时，绝不把旧项目名当成 remote_only 拉回本地
      markProjectDeletedLocally(cleanOld)
    }
    if (cleanNew !== '' && isDeletedName(cleanNew)) {
      clearDeletedProject(cleanNew)
    }
    if (typeof newDir === 'string' && newDir.trim() !== '') {
      notifyLocalProjectWrite(newDir)
    }
  }

  const markProjectDeletedLocally = (projectName: string): void => {
    const clean = typeof projectName === 'string' ? projectName.trim() : ''
    if (clean === '') return
    const activeScope = readStatus().scopeKey
    scopeKey = activeScope
    if (!isDeletedName(clean, activeScope)) {
      let set = deletedScopes.get(activeScope)
      if (set == null) {
        set = new Set<string>()
        deletedScopes.set(activeScope, set)
      }
      set.add(clean)
      writeDeletedProjectScopes(deletedFile, opts.stateDir, deletedScopes, activeScope)
    }
    removePendingProject(undefined, clean)
    removeConflict('project', clean)
  }

  const clearDeletedProject = (projectName: string): void => {
    const clean = typeof projectName === 'string' ? projectName.trim() : ''
    if (clean === '') return
    const activeScope = readStatus().scopeKey
    scopeKey = activeScope
    const want = nameKey(clean)
    let removed = false
    for (const sk of getDeletedScopeKeys(activeScope)) {
      const set = deletedScopes.get(sk)
      if (set == null) continue
      for (const item of [...set]) {
        if (nameKey(item) === want) {
          set.delete(item)
          removed = true
        }
      }
      if (set.size === 0) deletedScopes.delete(sk)
    }
    if (removed) {
      writeDeletedProjectScopes(deletedFile, opts.stateDir, deletedScopes, activeScope)
    }
  }

  const onConfigChanged = (): void => {
    if (stopped) return
    const st = readStatus()
    provider = st.provider
    connected = st.connected
    autoSync = st.autoSync
    scopeKey = st.scopeKey
    startupTimer = clearTimer(startupTimer)
    pollTimer = clearTimer(pollTimer)
    pushRetryTimer = clearTimer(pushRetryTimer)
    if (!connected || !autoSync) {
      debounceTimer = clearTimer(debounceTimer)
      runningRecheckTimer = clearTimer(runningRecheckTimer)
      afterRunTimer = clearTimer(afterRunTimer)
      manualWaitTimer = clearTimer(manualWaitTimer)
      if (!connected) {
        conflicts = []
        lastError = null
        pendingProjects.clear()
        waitingRunKeys.clear()
        pendingAssets = false
      }
      return
    }
    consecutivePollFailures = 0
    consecutiveIdlePolls = 0
    pushRetryCount = 0
    if (autoStart) {
      startupTimer = setTimeout(() => {
        startupTimer = null
        runSafely(syncAllCycle)
      }, Math.max(0, startupDelayMs))
    }
  }

  const triggerSyncNow = (): boolean => {
    if (stopped) return false
    const st = readStatus()
    provider = st.provider
    connected = st.connected
    autoSync = st.autoSync
    scopeKey = st.scopeKey
    if (!connected || syncing || isManualBusy()) return false
    startupTimer = clearTimer(startupTimer)
    pollTimer = clearTimer(pollTimer)
    debounceTimer = clearTimer(debounceTimer)
    pushRetryTimer = clearTimer(pushRetryTimer)
    consecutivePollFailures = 0
    consecutiveIdlePolls = 0
    runSafely(() => syncAllCycle({ forceManualTrigger: true }))
    return true
  }

  const onManualSyncResult = (info: ManualSyncClearInfo): void => {
    const nowIso = new Date().toISOString()
    if (info.scope === 'assets') {
      pendingAssets = false
      removeConflict('assets')
      if (info.action === 'pull') {
        lastPullAssetsAt = nowIso
        lastPullSeq += 1
        lastPulledProjects = []
      }
    } else {
      const targetName = (info.name ?? (info.projectDir ? basename(normDir(info.projectDir)) : '')).trim()
      removePendingProject(info.projectDir, targetName)
      removeConflict('project', targetName)
      if (info.action === 'delete_remote' && targetName !== '') {
        markProjectDeletedLocally(targetName)
      } else if ((info.action === 'pull' || info.action === 'push') && targetName !== '') {
        clearDeletedProject(targetName)
      }
    }
    lastSyncAt = nowIso
    lastError = null
    pushRetryCount = 0
    resetIdlePollBackoff(true)
  }

  const getState = (): CloudAutoSyncState => {
    const st = readStatus()
    provider = st.provider
    connected = st.connected
    autoSync = st.autoSync
    return {
      provider,
      connected,
      autoSync,
      syncing,
      currentAction,
      lastSyncAt,
      lastError,
      pendingProjects: [...pendingProjects.values()].map((e) => e.name),
      pendingAssets,
      conflicts: conflicts.map((c) => ({ ...c })),
      lastPullSeq,
      lastPulledProjects: [...lastPulledProjects],
      lastPullAssetsAt,
      lastPushAt,
      lastPushedSummary,
    }
  }

  if (autoStart && connected && autoSync) {
    startupTimer = setTimeout(() => {
      startupTimer = null
      runSafely(syncAllCycle)
    }, Math.max(0, startupDelayMs))
  }

  return {
    getState,
    syncAllCycle,
    triggerSyncNow,
    flushPending,
    notifyLocalProjectWrite,
    notifyLocalAssetsWrite,
    onProjectRenamedLocally,
    markProjectDeletedLocally,
    clearDeletedProject,
    isProjectDeletedLocally: isDeletedName,
    onConfigChanged,
    onManualSyncResult,
    beginManualSync: () => { manualSyncCount += 1 },
    endManualSync: () => { manualSyncCount = Math.max(0, manualSyncCount - 1) },
    stop: () => {
      stopped = true
      clearAllTimers()
    },
  }
}
