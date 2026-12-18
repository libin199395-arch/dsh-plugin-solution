/**
 * 多云自动同步前端展示纯函数（零定时器、零网络副作用、零运行期相对导入）。
 *
 * 自动同步的防抖推送、周期巡检、AI 运行避让与冲突刹车已全部迁移至后端常驻服务（`src/cloudsync-daemon.ts`）；
 * 前端首页与工作台统一轮询 `GET /cloud/auto-state`，本模块仅负责把后端快照映射为状态灯、tooltip 与冲突提示文案。
 */
import type { CloudProviderId } from './cloudsync-config-logic.js'

export type { CloudProviderId }

export const CLOUD_AUTO_STATE_POLL_MS = 5_000

export type CloudDotTone =
  | 'synced'
  | 'syncing'
  | 'local_ahead'
  | 'remote_ahead'
  | 'conflict'
  | 'pending'

export interface CloudConflictItem {
  scope: 'project' | 'assets'
  name: string
  localVersion: number
  remoteVersion: number
  baseVersion: number
}

/** 后端 `GET /cloud/auto-state` 返回的状态快照 */
export interface CloudAutoStateSnapshot {
  provider: CloudProviderId
  connected: boolean
  autoSync: boolean
  syncing: boolean
  currentAction: string | null
  lastSyncAt: string | null
  lastError: string | null
  pendingProjects: string[]
  pendingAssets: boolean
  conflicts: CloudConflictItem[]
  lastPullSeq: number
  lastPulledProjects: string[]
  lastPullAssetsAt: string | null
  lastPushAt: string | null
  lastPushedSummary: string | null
}

/** 兼容类型别名 */
export type CloudConflictBannerInfo = {
  localVersion: number
  remoteVersion: number
  baseVersion: number
  dismissed: boolean
}

export function createEmptyCloudAutoState(): CloudAutoStateSnapshot {
  return {
    provider: 'onedrive',
    connected: false,
    autoSync: true,
    syncing: false,
    currentAction: null,
    lastSyncAt: null,
    lastError: null,
    pendingProjects: [],
    pendingAssets: false,
    conflicts: [],
    lastPullSeq: 0,
    lastPulledProjects: [],
    lastPullAssetsAt: null,
    lastPushAt: null,
    lastPushedSummary: null,
  }
}

/** 将后端 `GET /cloud/auto-state` 原始 JSON 规整为前端安全快照 */
export function parseCloudAutoState(raw: Record<string, unknown> | null | undefined): CloudAutoStateSnapshot {
  if (raw == null) return createEmptyCloudAutoState()
  const pendingProjects = Array.isArray(raw.pendingProjects)
    ? raw.pendingProjects.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    : []
  const lastPulledProjects = Array.isArray(raw.lastPulledProjects)
    ? raw.lastPulledProjects.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    : []
  const conflicts: CloudConflictItem[] = []
  if (Array.isArray(raw.conflicts)) {
    for (const item of raw.conflicts) {
      if (item == null || typeof item !== 'object') continue
      const r = item as Record<string, unknown>
      const scope = r.scope === 'assets' ? 'assets' : 'project'
      const name = typeof r.name === 'string' && r.name.trim() !== '' ? r.name.trim() : (scope === 'assets' ? '全局资产库' : '')
      if (name === '') continue
      conflicts.push({
        scope,
        name,
        localVersion: Number(r.localVersion ?? 0),
        remoteVersion: Number(r.remoteVersion ?? 0),
        baseVersion: Number(r.baseVersion ?? 0),
      })
    }
  }
  const provider: CloudProviderId = raw.provider === 'huawei-obs'
    ? 'huawei-obs'
    : (raw.provider === 'huawei-drive' ? 'huawei-drive' : 'onedrive')
  return {
    provider,
    connected: raw.connected === true,
    autoSync: raw.autoSync !== false,
    syncing: raw.syncing === true,
    currentAction: typeof raw.currentAction === 'string' && raw.currentAction.trim() !== '' ? raw.currentAction.trim() : null,
    lastSyncAt: typeof raw.lastSyncAt === 'string' && raw.lastSyncAt.trim() !== '' ? raw.lastSyncAt.trim() : null,
    lastError: typeof raw.lastError === 'string' && raw.lastError.trim() !== '' ? raw.lastError.trim() : null,
    pendingProjects,
    pendingAssets: raw.pendingAssets === true,
    conflicts,
    lastPullSeq: typeof raw.lastPullSeq === 'number' && Number.isFinite(raw.lastPullSeq) ? raw.lastPullSeq : 0,
    lastPulledProjects,
    lastPullAssetsAt: typeof raw.lastPullAssetsAt === 'string' && raw.lastPullAssetsAt.trim() !== '' ? raw.lastPullAssetsAt.trim() : null,
    lastPushAt: typeof raw.lastPushAt === 'string' && raw.lastPushAt.trim() !== '' ? raw.lastPushAt.trim() : null,
    lastPushedSummary: typeof raw.lastPushedSummary === 'string' && raw.lastPushedSummary.trim() !== '' ? raw.lastPushedSummary.trim() : null,
  }
}

/** 后端状态快照 → 顶栏状态灯语义（🟢 已同步 / 🔵 同步中… / 🟠 有冲突或待处理） */
export function cloudToneOfAutoState(state: CloudAutoStateSnapshot): CloudDotTone {
  if (state.syncing) return 'syncing'
  if (state.conflicts.length > 0) return 'conflict'
  if (state.pendingProjects.length > 0 || state.pendingAssets || (state.lastError != null && state.lastError !== '')) {
    return 'pending'
  }
  return 'synced'
}

/** 冲突列表稳定签名（用于顶部冲突提醒条“暂时收起”去重，出现新冲突自动再弹出） */
export function conflictSignatureOf(conflicts: readonly CloudConflictItem[]): string {
  return conflicts
    .map((c) => `${c.scope}:${c.name}:${c.localVersion}:${c.remoteVersion}:${c.baseVersion}`)
    .sort()
    .join('|')
}

/** 生成首页 / 工作台顶部冲突提醒条的中文摘要文案 */
export function formatConflictSummary(conflicts: readonly CloudConflictItem[], currentProjectName?: string): string {
  if (conflicts.length === 0) return ''
  const norm = (s: string): string => s.trim().toLowerCase()
  if (currentProjectName != null && currentProjectName.trim() !== '') {
    const cur = conflicts.find((c) => c.scope === 'project' && norm(c.name) === norm(currentProjectName))
    if (cur != null) {
      const extra = conflicts.length > 1 ? `（另有 ${conflicts.length - 1} 处冲突）` : ''
      return `☁ 云端有新版本（v${cur.remoteVersion}），本机也有未推改动（v${cur.localVersion}）${extra}`
    }
  }
  if (conflicts.length === 1) {
    const c = conflicts[0]
    if (c.scope === 'assets') {
      return `☁ 全局资产库检测到双向改动冲突（本机 v${c.localVersion} / 云端 v${c.remoteVersion}）`
    }
    return `☁ 项目「${c.name}」检测到双向改动冲突（本机 v${c.localVersion} / 云端 v${c.remoteVersion}）`
  }
  const names = conflicts.slice(0, 3).map((c) => c.name).join('、')
  const tail = conflicts.length > 3 ? ` 等 ${conflicts.length} 处` : ''
  return `☁ 检测到 ${conflicts.length} 处双向改动冲突（${names}${tail}）`
}

/** 映射状态点语义到 CSS class */
export function cloudDotClass(tone: CloudDotTone): string {
  if (tone === 'syncing') return 'sw-cloud-dot syncing'
  if (tone === 'local_ahead') return 'sw-cloud-dot local'
  if (tone === 'remote_ahead' || tone === 'conflict' || tone === 'pending') return 'sw-cloud-dot warn'
  return 'sw-cloud-dot ok'
}

/** 生成首页/工作台云同步按钮的中文 tooltip 文案 */
export function formatCloudButtonTitle(opts: {
  provider?: CloudProviderId
  connected: boolean
  tone: CloudDotTone
  lastSyncAt?: string | null
  autoSync?: boolean
  currentAction?: string | null
  pendingRemoteCount?: number
  pendingPush?: boolean
  pendingCount?: number
  conflictCount?: number
  lastError?: string | null
}): string {
  if (!opts.connected) {
    return '云同步：跨设备增量同步当前项目与全局资产库'
  }
  const pLabel = opts.provider === 'huawei-obs'
    ? '华为云 OBS'
    : (opts.provider === 'huawei-drive' ? '华为云空间' : 'OneDrive')
  const prefix = `${pLabel} 云同步`
  const timePart = opts.lastSyncAt ? ` · 最近同步 ${opts.lastSyncAt}` : ''
  const autoPart = opts.autoSync === false ? '（自动同步已关闭）' : ''
  const errText = typeof opts.lastError === 'string' ? opts.lastError.trim() : ''
  const errPart = errText !== '' ? `（上次自动同步失败：${errText}，点开可手动重试）` : ''
  if (opts.tone === 'syncing') {
    const act = typeof opts.currentAction === 'string' && opts.currentAction.trim() !== '' ? opts.currentAction.trim() : '正在静默同步…'
    return `${prefix}：${act}`
  }
  if (opts.tone === 'conflict') {
    const cnt = opts.conflictCount != null && opts.conflictCount > 0 ? ` ${opts.conflictCount} 处` : ''
    return `${prefix}：检测到${cnt}双向改动冲突，请点开处理${timePart}`
  }
  if (opts.tone === 'remote_ahead') {
    const cnt = opts.pendingRemoteCount != null && opts.pendingRemoteCount > 0
      ? `（${opts.pendingRemoteCount} 个项目有更新）`
      : ''
    return `${prefix}：云端有更新待同步${cnt}${timePart}${errPart}`
  }
  if (opts.tone === 'pending' || opts.pendingPush === true) {
    const pCnt = opts.pendingCount ?? 0
    if (pCnt > 0 || opts.pendingPush === true) {
      const base = opts.autoSync === false
        ? `${prefix}：有本地未同步改动${autoPart}（点击可立即同步）`
        : `${prefix}：有本地待同步改动，后端将在停手后自动推送（点击可立即同步）`
      return `${base}${errPart}${timePart}`
    }
    return `${prefix}：自动同步存在待处理异常${errPart}${timePart}`
  }
  if (opts.tone === 'local_ahead') return `${prefix}：本地有待推送改动${autoPart}${errPart}${timePart}`
  return `${prefix}：已与云端同步${autoPart}${errPart}${timePart}`
}
