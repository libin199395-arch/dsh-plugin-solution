/**
 * Hybrid-ZIP 混合增量推拉引擎、项目云端五态巡检、远端项目改名与全局资产库同步（adapter 层）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { mirrorLegacyAsrConfigToShared } from '../asr.js'
import { mirrorLocalAiBillingToShared, mirrorLocalImBillingSnapshotsToShared } from '../billing.js'
import { safeNamePart } from '../cover.js'
import { renameSyncRetry, writeFileAtomic, writeFileSyncRetry } from '../fsretry.js'
import { mirrorHomeThreadsToShared, projectImHistoryDir, readImHistorySnapshot, sharedHomeImHistoryDir, sharedHomeImThreadsFile, syncHomeThreadsFromShared, writeImHistorySnapshot } from '../imhistory.js'
import { persistImSessionSeed, projectImSeedsDir, sharedHomeImSeedsDir } from '../imseeds.js'
import { HOME_IM_SCOPE, homeImThreadsFile, readIdeaThreads } from '../imstore.js'
import type { Board } from '../schema.js'
import { extractChatMessagesFromEvents } from '../session-diag.js'
import { readSessionLog } from '../sessionlog.js'
import { buildZip, parseZip } from '../zip.js'
import { assertNotAborted, assetsSyncStatePath, type CloudProviderId, CloudSyncError, collectAssetFiles, collectProjectFiles, defaultDeviceName, emitProgress, type FetchFn, formatNetworkError, getCloudStatus, hashManifestFiles, isInsideDir, LOCAL_SYNC_STATE_SCHEMA, type LocalSyncState, OVERVIEW_MANIFEST_CONCURRENCY, PROJECT_SKIP_DIR_NAMES, projectSyncStatePath, readBoardJsonOf, readBoardVersionOf, runWithConcurrency, sha256OfBuffer, shouldSkipAssetEntry, shouldSkipProjectEntry, SMALL_BUNDLE_NAME, SMALL_FILE_THRESHOLD, SYNC_DOWNLOAD_CONCURRENCY, SYNC_MANIFEST_NAME, SYNC_MANIFEST_SCHEMA, SYNC_PULL_TMP_PREFIX, SYNC_UPLOAD_CONCURRENCY, type SyncFileEntry, type SyncFileStorage, type SyncManifest, type SyncProgressEvent, type SyncStatus, validateProjectName, validateSafeScopeRelPath, writeLocalSyncStateFile } from './auth-transport.js'
import { cloudDeleteFile, cloudDeleteFolder, cloudDownloadFile, cloudFetchRemoteManifest, cloudListFolder, cloudRenameFolder, type CloudSession, cloudUploadFile, computeProjectSyncStatus, readLocalSyncStateForTarget, resolveCloudSession, sessionTargetOf } from './provider-transport.js'
import { mirrorObsBillingToShared, syncObsBillingConfigFromShared, updateObsStorageEstimateFromManifests } from './obs-billing.js'

export interface ProjectOverviewItem {
  projectName: string
  displayName: string
  projectDir: string | null
  status: SyncStatus
  localVersion: number | null
  remoteVersion: number | null
  baseVersion: number | null
  lastSyncAt: string | null
  remoteUpdatedAt: string | null
  remoteDeviceName: string | null
  pendingRemoteRenameFrom?: string
}

export interface AssetsOverview {
  status: SyncStatus
  localFileCount: number
  remoteFileCount: number
  localVersion: number | null
  remoteVersion: number | null
  lastSyncAt: string | null
  remoteUpdatedAt: string | null
  remoteDeviceName: string | null
}

export interface CloudOverviewResult {
  remoteRoot: string
  projects: ProjectOverviewItem[]
  assets: AssetsOverview
}

export interface SyncConflictResult {
  ok: false
  conflict: true
  reason: 'remote_newer' | 'local_newer'
  localVersion: number
  remoteVersion: number
  baseVersion: number
}

export interface PushProjectSuccess {
  ok: true
  projectDir: string
  projectName: string
  uploaded: number
  deleted: number
  skipped: number
  uploadedFiles: string[]
  deletedFiles: string[]
  boardVersion: number
  updatedAt: string
}

export type PushProjectResult = PushProjectSuccess | SyncConflictResult

export interface PullProjectSuccess {
  ok: true
  projectDir: string
  projectName: string
  downloaded: number
  deleted: number
  skipped: number
  downloadedFiles: string[]
  deletedFiles: string[]
  boardVersion: number
}

export type PullProjectResult = PullProjectSuccess | SyncConflictResult

export interface PushAssetsSuccess {
  ok: true
  uploaded: number
  deleted: number
  skipped: number
  uploadedFiles: string[]
  deletedFiles: string[]
  boardVersion: number
  updatedAt: string
}

export type PushAssetsResult = PushAssetsSuccess | SyncConflictResult

export interface PullAssetsSuccess {
  ok: true
  downloaded: number
  deleted: number
  skipped: number
  downloadedFiles: string[]
  deletedFiles: string[]
  boardVersion: number
}

export type PullAssetsResult = PullAssetsSuccess | SyncConflictResult

type SettledBox<T> = { ok: true; value: T } | { ok: false; error: unknown }

function settlePromise<T>(p: Promise<T>): Promise<SettledBox<T>> {
  return p.then(
    (value): SettledBox<T> => ({ ok: true, value }),
    (error): SettledBox<T> => ({ ok: false, error }),
  )
}

/** 汇总本地项目、云端项目与全局资产库的同步状态总览 */
export async function getCloudOverview(opts: {
  stateDir: string
  dataRoot: string
  projectRoot: string
  fetchFn?: FetchFn
  retryBaseDelayMs?: number
}): Promise<CloudOverviewResult> {
  const session = await resolveCloudSession(opts.stateDir, opts.fetchFn, opts.retryBaseDelayMs)
  const target = sessionTargetOf(session)
  const remoteRoot = session.remoteRoot
  const baseDelayMs = opts.retryBaseDelayMs

  // 1. 并行启动远端项目目录列举与资产库 manifest 拉取，同时在本地完成项目与资产库扫描（哈希缓存毫秒级）
  // 在同一微任务立即挂上 settlePromise，彻底消灭任意一方提前 reject 或提前跳出导致的悬空 Promise / unhandledRejection
  const remoteProjectsDir = `${remoteRoot}/projects`
  const remoteEntriesPromise = settlePromise(
    cloudListFolder(session, remoteProjectsDir, opts.fetchFn, baseDelayMs),
  )
  const remoteAssetsPromise = settlePromise(
    cloudFetchRemoteManifest(session, `${remoteRoot}/assets`, opts.fetchFn, undefined, baseDelayMs),
  )

  const localMap = new Map<string, {
    projectName: string
    displayName: string
    projectDir: string
    version: number
    syncState: LocalSyncState | null
  }>()
  if (opts.projectRoot !== '' && existsSync(opts.projectRoot)) {
    for (const ent of readdirSync(opts.projectRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      if (PROJECT_SKIP_DIR_NAMES.has(ent.name)) continue
      const dir = join(opts.projectRoot, ent.name)
      const info = readBoardVersionOf(dir)
      if (!info.hasBoard) continue
      localMap.set(ent.name, {
        projectName: ent.name,
        displayName: info.displayName,
        projectDir: resolve(dir),
        version: info.version,
        syncState: readLocalSyncStateForTarget(projectSyncStatePath(dir), target),
      })
    }
  }
  const localAssetFiles = collectAssetFiles(opts.dataRoot)
  const localAssetCount = Object.keys(localAssetFiles).length
  const localAssetsHash = hashManifestFiles(localAssetFiles)
  const assetsState = readLocalSyncStateForTarget(assetsSyncStatePath(opts.stateDir), target)

  // 2. 高并发（OVERVIEW_MANIFEST_CONCURRENCY）拉取全部远端项目 manifest，并与远端资产库 manifest 并行收口
  const remoteEntriesBox = await remoteEntriesPromise
  if (!remoteEntriesBox.ok) {
    throw remoteEntriesBox.error
  }
  const remoteEntries = remoteEntriesBox.value
  const remoteFolderNames = (remoteEntries ?? []).filter((e) => e.isFolder).map((e) => e.name)
  const remoteMap = new Map<string, SyncManifest>()
  await runWithConcurrency(remoteFolderNames, OVERVIEW_MANIFEST_CONCURRENCY, async (name) => {
    const manifest = await cloudFetchRemoteManifest(session, `${remoteProjectsDir}/${name}`, opts.fetchFn, undefined, baseDelayMs)
    if (manifest != null) remoteMap.set(name, manifest)
  })
  const remoteAssetsBox = await remoteAssetsPromise
  if (!remoteAssetsBox.ok) {
    throw remoteAssetsBox.error
  }
  const remoteAssetsManifest = remoteAssetsBox.value

  // 华为云 OBS 巡检顺手基于全量 manifest 纯本地推导云端存储容量与对象数（0 额外请求、0 流出流量、不改写 shared/billing）
  if (session.provider === 'huawei-obs') {
    try {
      const manifests: SyncManifest[] = [...remoteMap.values()]
      if (remoteAssetsManifest != null) manifests.push(remoteAssetsManifest)
      updateObsStorageEstimateFromManifests(opts.stateDir, {
        bucket: session.obs.bucket,
        remoteRoot,
        manifests,
      })
    } catch { /* 容量推导异常绝不阻断云端总览 */ }
  }

  // 3. 合并计算项目状态
  const allNames = [...new Set([...localMap.keys(), ...remoteMap.keys()])].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const projects: ProjectOverviewItem[] = allNames.map((projectName) => {
    const local = localMap.get(projectName) ?? null
    const remote = remoteMap.get(projectName) ?? null
    const status = computeProjectSyncStatus(
      local != null,
      remote != null,
      local?.version ?? 0,
      remote,
      local?.syncState ?? null,
    )
    return {
      projectName,
      displayName: local?.displayName ?? remote?.displayName ?? projectName,
      projectDir: local?.projectDir ?? null,
      status,
      localVersion: local != null ? local.version : null,
      remoteVersion: remote != null ? remote.boardVersion : null,
      baseVersion: local?.syncState?.baseBoardVersion ?? null,
      lastSyncAt: local?.syncState?.lastSyncAt || null,
      remoteUpdatedAt: remote?.updatedAt || null,
      remoteDeviceName: remote?.deviceName || null,
      ...(local?.syncState?.pendingRemoteRenameFrom ? { pendingRemoteRenameFrom: local.syncState.pendingRemoteRenameFrom } : {}),
    }
  })

  // 4. 计算全局资产库状态

  let assetsStatus: SyncStatus
  if (remoteAssetsManifest == null) {
    assetsStatus = localAssetCount > 0 ? 'local_only' : 'synced'
  } else if (assetsState == null) {
    if (localAssetCount === 0) assetsStatus = 'remote_only'
    else if (localAssetsHash === hashManifestFiles(remoteAssetsManifest.files)) assetsStatus = 'synced'
    else assetsStatus = 'conflict'
  } else {
    const localChanged = assetsState.filesHash != null && localAssetsHash !== assetsState.filesHash
    const remoteChanged = remoteAssetsManifest.boardVersion > assetsState.baseBoardVersion
      || (remoteAssetsManifest.updatedAt !== '' && remoteAssetsManifest.updatedAt !== assetsState.remoteUpdatedAt)
    if (localChanged && remoteChanged) assetsStatus = 'conflict'
    else if (localChanged) assetsStatus = 'local_ahead'
    else if (remoteChanged) assetsStatus = 'remote_ahead'
    else assetsStatus = 'synced'
  }

  return {
    remoteRoot,
    projects,
    assets: {
      status: assetsStatus,
      localFileCount: localAssetCount,
      remoteFileCount: remoteAssetsManifest != null ? Object.keys(remoteAssetsManifest.files).length : 0,
      localVersion: assetsState?.baseBoardVersion ?? null,
      remoteVersion: remoteAssetsManifest?.boardVersion ?? null,
      lastSyncAt: assetsState?.lastSyncAt || null,
      remoteUpdatedAt: remoteAssetsManifest?.updatedAt || null,
      remoteDeviceName: remoteAssetsManifest?.deviceName || null,
    },
  }
}

/**
 * 按云厂商分流小文件合包阈值：
 * - `onedrive` / `huawei-drive`：保持 256 KiB（`SMALL_FILE_THRESHOLD`），`< 256 KiB` 走 `small-bundle.zip` 降低云盘 API 请求频率；
 * - `huawei-obs`：阈值为 `0`，全部文件一律以 `storage: 'blob'` 独立存放于 `files/<rel>`，避免改单个小文件触发整包重下流量放大。
 */
export function smallFileThresholdForProvider(provider: CloudProviderId): number {
  return provider === 'huawei-obs' ? 0 : SMALL_FILE_THRESHOLD
}

function serializeSyncManifest(provider: CloudProviderId, manifest: SyncManifest): Buffer {
  const text = provider === 'huawei-obs'
    ? JSON.stringify(manifest)
    : JSON.stringify(manifest, null, 2) + '\n'
  return Buffer.from(text, 'utf8')
}

export interface HybridPushPlanResult {
  manifestFiles: Record<string, SyncFileEntry>
  bundleSha256?: string
  bundleSize: number
  bundleFileCount: number
  uploadedFiles: string[]
  deletedFiles: string[]
  skipped: number
  cleanupOldBundle: boolean
  blobUploadedCount: number
}

async function executeHybridPush(opts: {
  session: CloudSession
  scopeRemotePath: string
  baseDir: string
  localFiles: Record<string, SyncFileEntry>
  remoteManifest: SyncManifest | null
  fetchFn?: FetchFn
  retryBaseDelayMs?: number
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
}): Promise<HybridPushPlanResult> {
  const { session, scopeRemotePath, baseDir, localFiles, remoteManifest, fetchFn, retryBaseDelayMs, onProgress, signal } = opts
  assertNotAborted(signal)

  const remoteFiles = remoteManifest?.files ?? {}
  const isRemoteHybrid = remoteManifest?.mode === 'hybrid-zip'

  // 1. 按云厂商合包阈值拆分小文件（bundle）与独立文件（blob），并统计真实业务文件变更数
  const smallThreshold = smallFileThresholdForProvider(session.provider)
  const smallFiles: Record<string, SyncFileEntry> = {}
  const largeFiles: Record<string, SyncFileEntry> = {}
  const manifestFiles: Record<string, SyncFileEntry> = {}
  const uploadedFiles: string[] = []
  let skipped = 0

  for (const [rel, entry] of Object.entries(localFiles)) {
    const storage: SyncFileStorage = smallThreshold > 0 && entry.size < smallThreshold ? 'bundle' : 'blob'
    const tagged: SyncFileEntry = { size: entry.size, sha256: entry.sha256, storage }
    manifestFiles[rel] = tagged
    if (storage === 'bundle') smallFiles[rel] = tagged
    else largeFiles[rel] = tagged

    const remoteEntry = remoteFiles[rel]
    if (remoteEntry != null && remoteEntry.sha256 === entry.sha256) {
      skipped += 1
    } else {
      uploadedFiles.push(rel)
    }
  }
  uploadedFiles.sort()

  const deletedFiles = Object.keys(remoteFiles)
    .filter((rel) => !Object.prototype.hasOwnProperty.call(localFiles, rel))
    .sort()

  // 2. 对比 smallFiles 与远端 storage === 'bundle' 集合，决定是否需要打包并上传 small-bundle.zip
  const smallKeys = Object.keys(smallFiles).sort()
  const remoteBundleMap: Record<string, SyncFileEntry> = {}
  const remoteBlobMap: Record<string, SyncFileEntry> = {}
  if (isRemoteHybrid) {
    for (const [rel, entry] of Object.entries(remoteFiles)) {
      if (entry.storage === 'bundle') remoteBundleMap[rel] = entry
      else if (entry.storage === 'blob') remoteBlobMap[rel] = entry
    }
  }
  const remoteBundleKeys = Object.keys(remoteBundleMap)

  let needsBundleUpload = false
  let needDeleteOldBundle = false
  let bundleBuf: Buffer | null = null
  let bundleSha256: string | undefined
  let bundleSize = 0

  if (smallKeys.length === 0) {
    needDeleteOldBundle = isRemoteHybrid && (
      (remoteManifest?.bundleFileCount ?? 0) > 0
      || Boolean(remoteManifest?.bundleSha256)
      || remoteBundleKeys.length > 0
    )
  } else {
    const smallChanged = !isRemoteHybrid
      || !remoteManifest?.bundleSha256
      || remoteBundleKeys.length !== smallKeys.length
      || smallKeys.some((rel) => remoteBundleMap[rel]?.sha256 !== smallFiles[rel].sha256)

    if (smallChanged) {
      needsBundleUpload = true
      emitProgress(onProgress, {
        phase: 'packing',
        done: 0,
        total: smallKeys.length,
        detail: `正在打包 ${smallKeys.length} 个小文件…`,
      })
      const zipEntries: Array<{ name: string; data: Buffer }> = []
      for (let i = 0; i < smallKeys.length; i += 1) {
        assertNotAborted(signal)
        const rel = smallKeys[i]
        const full = join(baseDir, ...rel.split('/'))
        zipEntries.push({ name: rel, data: readFileSync(full) })
      }
      assertNotAborted(signal)
      bundleBuf = buildZip(zipEntries)
      bundleSha256 = sha256OfBuffer(bundleBuf)
      bundleSize = bundleBuf.length
      emitProgress(onProgress, {
        phase: 'packing',
        done: smallKeys.length,
        total: smallKeys.length,
        detail: `已打包 ${smallKeys.length} 个小文件`,
      })
    } else {
      bundleSha256 = remoteManifest?.bundleSha256
      bundleSize = remoteManifest?.bundleSize ?? 0
    }
  }

  // 3. 对比 largeFiles 与远端 storage === 'blob' 集合
  const largeKeys = Object.keys(largeFiles).sort()
  const largeToUpload = largeKeys.filter((rel) => remoteBlobMap[rel]?.sha256 !== largeFiles[rel].sha256)
  const largeToDelete = Object.keys(remoteBlobMap)
    .filter((rel) => !Object.prototype.hasOwnProperty.call(largeFiles, rel))
    .sort()

  // 4. 执行传输：先传小文件合包（如有），再并发传独立文件并清理远端移除的独立文件
  // 注意：废弃的旧 small-bundle.zip 绝不在此处提前删除，由调用方在新 .sync-manifest.json 上传成功后再尽力清理，确保断网/取消一致性
  const totalTasks = (needsBundleUpload ? 1 : 0)
    + largeToUpload.length
    + largeToDelete.length
  const bytesTotal = (needsBundleUpload && bundleBuf != null ? bundleBuf.length : 0)
    + largeToUpload.reduce((sum, rel) => sum + largeFiles[rel].size, 0)
  let doneTasks = 0
  let bytesDone = 0
  let blobUploadedCount = 0

  if (totalTasks > 0) {
    emitProgress(onProgress, {
      phase: 'transferring',
      done: 0,
      total: totalTasks,
      detail: needsBundleUpload ? SMALL_BUNDLE_NAME : (largeToUpload[0] ?? largeToDelete[0] ?? ''),
      bytesDone: 0,
      bytesTotal,
    })
  }

  if (needsBundleUpload && bundleBuf != null) {
    assertNotAborted(signal)
    await cloudUploadFile(session, `${scopeRemotePath}/${SMALL_BUNDLE_NAME}`, bundleBuf, fetchFn, retryBaseDelayMs, signal)
    doneTasks += 1
    bytesDone += bundleBuf.length
    emitProgress(onProgress, {
      phase: 'transferring',
      done: doneTasks,
      total: totalTasks,
      detail: SMALL_BUNDLE_NAME,
      bytesDone,
      bytesTotal,
    })
  }

  await runWithConcurrency(largeToUpload, SYNC_UPLOAD_CONCURRENCY, async (rel) => {
    assertNotAborted(signal)
    const full = join(baseDir, ...rel.split('/'))
    const buf = readFileSync(full)
    await cloudUploadFile(session, `${scopeRemotePath}/files/${rel}`, buf, fetchFn, retryBaseDelayMs, signal)
    blobUploadedCount += 1
    doneTasks += 1
    bytesDone += buf.length
    emitProgress(onProgress, {
      phase: 'transferring',
      done: doneTasks,
      total: totalTasks,
      detail: rel,
      bytesDone,
      bytesTotal,
    })
  }, signal)

  await runWithConcurrency(largeToDelete, SYNC_UPLOAD_CONCURRENCY, async (rel) => {
    assertNotAborted(signal)
    await cloudDeleteFile(session, `${scopeRemotePath}/files/${rel}`, fetchFn, retryBaseDelayMs, signal)
    doneTasks += 1
    emitProgress(onProgress, {
      phase: 'transferring',
      done: doneTasks,
      total: totalTasks,
      detail: `清理 ${rel}`,
      bytesDone,
      bytesTotal,
    })
  }, signal)

  return {
    manifestFiles,
    ...(bundleSha256 ? { bundleSha256 } : {}),
    bundleSize,
    bundleFileCount: smallKeys.length,
    uploadedFiles,
    deletedFiles,
    skipped,
    cleanupOldBundle: needDeleteOldBundle,
    blobUploadedCount,
  }
}

export interface HybridPullResult {
  downloadedFiles: string[]
  deletedFiles: string[]
  skipped: number
}

async function executeHybridPull(opts: {
  session: CloudSession
  scopeRemotePath: string
  baseDir: string
  stagingParentDir?: string
  localFiles: Record<string, SyncFileEntry>
  remoteManifest: SyncManifest
  shouldSkipFile: (relPosix: string, isDir: boolean) => boolean
  missingLabel: string
  fetchFn?: FetchFn
  retryBaseDelayMs?: number
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
  onBeforeCommit?: () => void
}): Promise<HybridPullResult> {
  const {
    session,
    scopeRemotePath,
    baseDir,
    localFiles,
    remoteManifest,
    shouldSkipFile,
    missingLabel,
    fetchFn,
    retryBaseDelayMs,
    onProgress,
    signal,
    onBeforeCommit,
  } = opts
  assertNotAborted(signal)

  // 过滤远端清单中的安全且可同步条目（绝不覆盖 workbench.json / workspace.json / sync-state.json 等）
  const validRemoteFiles: Record<string, SyncFileEntry> = {}
  const toDownload: string[] = []
  let skipped = 0

  for (const [rawRel, entry] of Object.entries(remoteManifest.files)) {
    const parts = validateSafeScopeRelPath(rawRel)
    if (parts == null) continue
    const rel = parts.join('/')
    if (shouldSkipFile(rel, false)) continue
    const destAbs = resolve(baseDir, ...parts)
    if (!isInsideDir(baseDir, destAbs)) continue
    validRemoteFiles[rel] = entry
    const localEntry = localFiles[rel]
    if (localEntry != null && localEntry.sha256 === entry.sha256) {
      skipped += 1
    } else {
      toDownload.push(rel)
    }
  }
  toDownload.sort()

  const toDelete = Object.keys(localFiles)
    .filter((rel) => !Object.prototype.hasOwnProperty.call(validRemoteFiles, rel))
    .sort()

  const verifyExpectedSha256 = (rel: string, buf: Buffer, expectedSha256: string | undefined): void => {
    const expected = typeof expectedSha256 === 'string' ? expectedSha256.trim().toLowerCase() : ''
    if (expected === '') return
    const actual = sha256OfBuffer(buf)
    if (actual !== expected) {
      throw new CloudSyncError(
        `云端文件完整性校验失败（SHA-256 不匹配）：${rel}`,
        'REMOTE_HASH_MISMATCH',
        502,
      )
    }
  }

  // 与 baseDir 同盘的隐藏临时暂存目录，保证阶段一零污染业务文件、阶段二毫秒级同盘原子替换
  const stagingParent = resolve(opts.stagingParentDir ?? baseDir)
  const stagingParentExisted = existsSync(stagingParent)
  const stagingId = `${process.pid}-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`
  const stagingDir = join(stagingParent, `${SYNC_PULL_TMP_PREFIX}${stagingId}`)
  let stagingCreated = false

  const ensureStagingDir = (): void => {
    if (stagingCreated) return
    mkdirSync(stagingDir, { recursive: true })
    stagingCreated = true
  }

  const stagedBlobs: Array<{ rel: string; stagedAbs: string; destAbs: string }> = []
  const verifiedBundleEntries: Array<{ rel: string; destAbs: string; buf: Buffer }> = []

  try {
    // ============ 阶段一：网络传输与完整性预校验（零业务文件改动） ============
    if (remoteManifest.mode === 'hybrid-zip') {
      const bundleToApply = toDownload.filter((rel) => validRemoteFiles[rel].storage === 'bundle')
      const blobsToDownload = toDownload.filter((rel) => validRemoteFiles[rel].storage !== 'bundle')
      const needsBundleDownload = bundleToApply.length > 0

      const totalTasks = (needsBundleDownload ? 1 : 0) + blobsToDownload.length
      const bytesTotal = (needsBundleDownload ? (remoteManifest.bundleSize ?? 0) : 0)
        + blobsToDownload.reduce((sum, rel) => sum + validRemoteFiles[rel].size, 0)
      let doneTasks = 0
      let bytesDone = 0

      if (totalTasks > 0) {
        emitProgress(onProgress, {
          phase: 'transferring',
          done: 0,
          total: totalTasks,
          detail: needsBundleDownload ? SMALL_BUNDLE_NAME : (blobsToDownload[0] ?? ''),
          bytesDone: 0,
          bytesTotal,
        })
      }

      if (needsBundleDownload) {
        assertNotAborted(signal)
        const bundleBuf = await cloudDownloadFile(session, `${scopeRemotePath}/${SMALL_BUNDLE_NAME}`, fetchFn, retryBaseDelayMs, signal)
        if (bundleBuf == null) {
          throw new CloudSyncError(`云端缺少小文件合包：${SMALL_BUNDLE_NAME}`, 'REMOTE_FILE_MISSING', 502)
        }
        verifyExpectedSha256(SMALL_BUNDLE_NAME, bundleBuf, remoteManifest.bundleSha256)
        doneTasks += 1
        bytesDone += bundleBuf.length
        emitProgress(onProgress, {
          phase: 'transferring',
          done: doneTasks,
          total: totalTasks,
          detail: SMALL_BUNDLE_NAME,
          bytesDone,
          bytesTotal: Math.max(bytesTotal, bytesDone),
        })

        // 阶段一在内存中解包并完成路径安全与 SHA-256 预校验（不触碰 baseDir 业务文件）
        assertNotAborted(signal)
        const zipMap = parseZip(bundleBuf)
        for (const rel of bundleToApply) {
          assertNotAborted(signal)
          const parts = validateSafeScopeRelPath(rel)
          if (parts == null || shouldSkipFile(rel, false)) continue
          const destAbs = resolve(baseDir, ...parts)
          if (!isInsideDir(baseDir, destAbs)) {
            throw new CloudSyncError('拒绝写入越界路径：' + rel, 'PATH_TRAVERSAL', 400)
          }
          const buf = zipMap.get(rel)
          if (buf == null) {
            throw new CloudSyncError(`小文件合包缺少清单声明的文件：${rel}`, 'REMOTE_FILE_MISSING', 502)
          }
          verifyExpectedSha256(rel, buf, validRemoteFiles[rel].sha256)
          verifiedBundleEntries.push({ rel, destAbs, buf })
        }
      }

      await runWithConcurrency(blobsToDownload, SYNC_DOWNLOAD_CONCURRENCY, async (rel) => {
        assertNotAborted(signal)
        const parts = validateSafeScopeRelPath(rel)
        if (parts == null) {
          throw new CloudSyncError('拒绝写入越界路径：' + rel, 'PATH_TRAVERSAL', 400)
        }
        const destAbs = resolve(baseDir, ...parts)
        if (!isInsideDir(baseDir, destAbs)) {
          throw new CloudSyncError('拒绝写入越界路径：' + rel, 'PATH_TRAVERSAL', 400)
        }
        const stagedAbs = resolve(stagingDir, ...parts)
        if (!isInsideDir(stagingDir, stagedAbs)) {
          throw new CloudSyncError('拒绝写入越界路径：' + rel, 'PATH_TRAVERSAL', 400)
        }
        const remoteObjPath = validRemoteFiles[rel].storage === 'blob'
          ? `${scopeRemotePath}/files/${rel}`
          : `${scopeRemotePath}/${rel}`
        const buf = await cloudDownloadFile(session, remoteObjPath, fetchFn, retryBaseDelayMs, signal)
        if (buf == null) {
          throw new CloudSyncError(`${missingLabel}：${rel}`, 'REMOTE_FILE_MISSING', 502)
        }
        verifyExpectedSha256(rel, buf, validRemoteFiles[rel].sha256)
        assertNotAborted(signal)
        ensureStagingDir()
        mkdirSync(dirname(stagedAbs), { recursive: true })
        writeFileAtomic(stagedAbs, buf)
        stagedBlobs.push({ rel, stagedAbs, destAbs })
        doneTasks += 1
        bytesDone += buf.length
        emitProgress(onProgress, {
          phase: 'transferring',
          done: doneTasks,
          total: totalTasks,
          detail: rel,
          bytesDone,
          bytesTotal: Math.max(bytesTotal, bytesDone),
        })
      }, signal)
    } else {
      // 兼容旧版逐文件远端 manifest（同样在阶段一先校验并写入 stagingDir）
      const totalTasks = toDownload.length
      const bytesTotal = toDownload.reduce((sum, rel) => sum + validRemoteFiles[rel].size, 0)
      let doneTasks = 0
      let bytesDone = 0
      if (totalTasks > 0) {
        emitProgress(onProgress, {
          phase: 'transferring',
          done: 0,
          total: totalTasks,
          detail: toDownload[0] ?? '',
          bytesDone: 0,
          bytesTotal,
        })
      }
      await runWithConcurrency(toDownload, SYNC_DOWNLOAD_CONCURRENCY, async (rel) => {
        assertNotAborted(signal)
        const parts = validateSafeScopeRelPath(rel)
        if (parts == null) {
          throw new CloudSyncError('拒绝写入越界路径：' + rel, 'PATH_TRAVERSAL', 400)
        }
        const destAbs = resolve(baseDir, ...parts)
        if (!isInsideDir(baseDir, destAbs)) {
          throw new CloudSyncError('拒绝写入越界路径：' + rel, 'PATH_TRAVERSAL', 400)
        }
        const stagedAbs = resolve(stagingDir, ...parts)
        if (!isInsideDir(stagingDir, stagedAbs)) {
          throw new CloudSyncError('拒绝写入越界路径：' + rel, 'PATH_TRAVERSAL', 400)
        }
        const buf = await cloudDownloadFile(session, `${scopeRemotePath}/${rel}`, fetchFn, retryBaseDelayMs, signal)
        if (buf == null) {
          throw new CloudSyncError(`${missingLabel}：${rel}`, 'REMOTE_FILE_MISSING', 502)
        }
        verifyExpectedSha256(rel, buf, validRemoteFiles[rel].sha256)
        assertNotAborted(signal)
        ensureStagingDir()
        mkdirSync(dirname(stagedAbs), { recursive: true })
        writeFileAtomic(stagedAbs, buf)
        stagedBlobs.push({ rel, stagedAbs, destAbs })
        doneTasks += 1
        bytesDone += buf.length
        emitProgress(onProgress, {
          phase: 'transferring',
          done: doneTasks,
          total: totalTasks,
          detail: rel,
          bytesDone,
          bytesTotal: Math.max(bytesTotal, bytesDone),
        })
      }, signal)
    }

    // ============ 阶段二：纯本地快速落盘提交（无任何网络 I/O） ============
    // 落盘前做最后一次中止检查；一旦进入纯本地提交则一气呵成跑完，避免留下半套文件
    assertNotAborted(signal)
    onBeforeCommit?.()

    stagedBlobs.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
    for (const item of stagedBlobs) {
      mkdirSync(dirname(item.destAbs), { recursive: true })
      try {
        renameSyncRetry(item.stagedAbs, item.destAbs)
      } catch (err) {
        if ((err as { code?: string })?.code === 'EXDEV') {
          writeFileAtomic(item.destAbs, readFileSync(item.stagedAbs))
          try { rmSync(item.stagedAbs, { force: true }) } catch { /* ignore */ }
        } else {
          throw err
        }
      }
    }

    if (verifiedBundleEntries.length > 0) {
      emitProgress(onProgress, {
        phase: 'extracting',
        done: 0,
        total: verifiedBundleEntries.length,
        detail: `正在解包 ${verifiedBundleEntries.length} 个小文件…`,
      })
      for (let i = 0; i < verifiedBundleEntries.length; i += 1) {
        const entry = verifiedBundleEntries[i]
        mkdirSync(dirname(entry.destAbs), { recursive: true })
        writeFileAtomic(entry.destAbs, entry.buf)
        if ((i + 1) % 25 === 0 || i + 1 === verifiedBundleEntries.length) {
          emitProgress(onProgress, {
            phase: 'extracting',
            done: i + 1,
            total: verifiedBundleEntries.length,
            detail: entry.rel,
          })
        }
      }
    }

    for (const rel of toDelete) {
      if (shouldSkipFile(rel, false)) continue
      const abs = resolve(baseDir, ...rel.split('/'))
      if (!isInsideDir(baseDir, abs)) continue
      try { rmSync(abs, { force: true }) } catch { /* ignore */ }
    }

    return {
      downloadedFiles: toDownload,
      deletedFiles: toDelete,
      skipped,
    }
  } finally {
    if (stagingCreated || existsSync(stagingDir)) {
      try { rmSync(stagingDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    if (!stagingParentExisted && stagingCreated && existsSync(stagingParent)) {
      try { rmdirSync(stagingParent) } catch { /* 非空目录保留 */ }
    }
  }
}

/**
 * 轻量同步重命名 OneDrive 云盘上的单个项目目录（单次 Graph `PATCH`，零文件重传）：
 *  - 未连接 OneDrive：静默跳过；
 *  - 新旧安全名一致：静默跳过；
 *  - 200 OK：清除本地 `sync-state.json` 中的 `pendingRemoteRenameFrom`（如有）；
 *  - 404 Not Found：云盘尚无旧目录（`local_only`），清除残留 `pendingRemoteRenameFrom` 并静默跳过；
 *  - 409 Conflict：云盘已存在同名目标目录，返回冲突告警（绝不覆盖）；
 *  - 网络/服务异常：若传入 `projectDir` 且本地已有 `sync-state.json`，写入 `pendingRemoteRenameFrom` 待下次推送自动补救。
 */
export async function renameRemoteProject(opts: {
  stateDir: string
  oldProjectName: string
  newProjectName: string
  projectDir?: string
  fetchFn?: FetchFn
  retryBaseDelayMs?: number
  signal?: AbortSignal
}): Promise<{
  ok: boolean
  renamed?: boolean
  skipped?: boolean
  reason?: 'not_connected' | 'same_name' | 'remote_not_found'
  conflict?: boolean
  error?: string
}> {
  const status = getCloudStatus(opts.stateDir)
  if (status.connected !== true) {
    return { ok: true, skipped: true, reason: 'not_connected' }
  }
  const activeTarget = status.provider === 'huawei-obs'
    ? { provider: 'huawei-obs' as const, obsBucket: status.obs?.bucket ?? '' }
    : (status.provider === 'huawei-drive'
      ? { provider: 'huawei-drive' as const }
      : { provider: 'onedrive' as const })

  let oldSafe: string
  let newSafe: string
  try {
    const oldRaw = String(opts.oldProjectName ?? '').trim()
    const newRaw = String(opts.newProjectName ?? '').trim()
    oldSafe = validateProjectName(safeNamePart(oldRaw) || oldRaw)
    newSafe = validateProjectName(safeNamePart(newRaw) || newRaw)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }

  if (oldSafe === newSafe) {
    return { ok: true, skipped: true, reason: 'same_name' }
  }

  const clearPendingFlag = (): void => {
    if (opts.projectDir == null || opts.projectDir.trim() === '') return
    try {
      const syncFile = projectSyncStatePath(resolve(opts.projectDir))
      const existing = readLocalSyncStateForTarget(syncFile, activeTarget)
      if (existing != null && existing.pendingRemoteRenameFrom != null) {
        const { pendingRemoteRenameFrom: _drop, ...rest } = existing
        writeLocalSyncStateFile(syncFile, rest)
      }
    } catch { /* 清理离线标记失败不阻断 */ }
  }

  const markPendingFlag = (): void => {
    if (opts.projectDir == null || opts.projectDir.trim() === '') return
    try {
      const syncFile = projectSyncStatePath(resolve(opts.projectDir))
      const existing = readLocalSyncStateForTarget(syncFile, activeTarget)
      if (existing == null) return
      const originOld = existing.pendingRemoteRenameFrom || oldSafe
      if (originOld === newSafe) {
        const { pendingRemoteRenameFrom: _drop, ...rest } = existing
        writeLocalSyncStateFile(syncFile, rest)
      } else {
        writeLocalSyncStateFile(syncFile, { ...existing, pendingRemoteRenameFrom: originOld })
      }
    } catch { /* 写离线标记失败不阻断 */ }
  }

  try {
    assertNotAborted(opts.signal)
    const baseDelayMs = opts.retryBaseDelayMs ?? (opts.fetchFn != null ? 0 : undefined)
    const session = await resolveCloudSession(
      opts.stateDir,
      opts.fetchFn,
      baseDelayMs,
      opts.signal,
    )
    const oldRemotePath = `${session.remoteRoot}/projects/${oldSafe}`
    const newRemotePath = `${session.remoteRoot}/projects/${newSafe}`
    const res = await cloudRenameFolder(
      session,
      oldRemotePath,
      newRemotePath,
      opts.fetchFn,
      baseDelayMs,
      opts.signal,
    )
    if (res.ok) {
      clearPendingFlag()
      return res
    }
    if (res.conflict) {
      return res
    }
    markPendingFlag()
    return res
  } catch (e) {
    markPendingFlag()
    const msg = e instanceof CloudSyncError
      ? e.message
      : (e instanceof Error ? formatNetworkError(e) : String(e))
    return { ok: false, error: msg }
  }
}

export interface DeleteRemoteProjectResult {
  ok: true
  projectName: string
  remotePath: string
  deleted: boolean
  clearedLocalSyncState: boolean
}

/** 删除云端单个项目备份目录（OneDrive 移入回收站 / OBS 批量删前缀；404 或空前缀视为已删除），并清理本地云同步基线 */
export async function deleteRemoteProject(opts: {
  stateDir: string
  projectName: string
  projectDir?: string
  fetchFn?: FetchFn
  retryBaseDelayMs?: number
  signal?: AbortSignal
}): Promise<DeleteRemoteProjectResult> {
  assertNotAborted(opts.signal)
  const safeName = validateProjectName(opts.projectName)
  const baseDelayMs = opts.retryBaseDelayMs ?? (opts.fetchFn != null ? 0 : undefined)
  const session = await resolveCloudSession(
    opts.stateDir,
    opts.fetchFn,
    baseDelayMs,
    opts.signal,
  )
  const remotePath = `${session.remoteRoot}/projects/${safeName}`
  const deleted = await cloudDeleteFolder(
    session,
    remotePath,
    opts.fetchFn,
    baseDelayMs,
    opts.signal,
  )
  let clearedLocalSyncState = false
  if (typeof opts.projectDir === 'string' && opts.projectDir.trim() !== '') {
    try {
      const syncFile = projectSyncStatePath(resolve(opts.projectDir))
      if (existsSync(syncFile) && readLocalSyncStateForTarget(syncFile, sessionTargetOf(session)) != null) {
        rmSync(syncFile, { force: true })
        clearedLocalSyncState = true
      }
    } catch { /* 本地同步状态文件清理失败不阻断云端删除结果 */ }
  }
  return {
    ok: true,
    projectName: safeName,
    remotePath,
    deleted,
    clearedLocalSyncState,
  }
}

/** 推送项目前补齐存量本机历史日志到 `.plan-board/im-history/` 与 `.plan-board/im-seeds/`（失败静默跳过，绝不阻塞同步） */
export function backfillProjectImHistorySnapshots(projectDir: string, dshHome?: string): void {
  try {
    const home = (dshHome ?? '').trim() || (process.env.DSH_HOME ?? join(homedir(), '.dsh'))
    const historyDir = projectImHistoryDir(projectDir)
    const candidates: Array<{ threadId: string; sessionId: string }> = []

    for (const t of readIdeaThreads(projectDir)) {
      if (t.sessionId !== '') candidates.push({ threadId: t.id, sessionId: t.sessionId })
    }

    const boardPath = join(projectDir, '.plan-board', 'plan.board.json')
    if (existsSync(boardPath)) {
      try {
        const board = JSON.parse(readFileSync(boardPath, 'utf8')) as Partial<Board> | null
        const nodes = Array.isArray(board?.nodes) ? board.nodes : []
        for (const n of nodes) {
          if (n == null || typeof n !== 'object') continue
          const nid = typeof n.id === 'string' ? n.id.trim() : ''
          if (nid === '') continue
          const cid = typeof n.childId === 'string' ? n.childId.trim() : ''
          if (cid !== '') candidates.push({ threadId: 'unit:' + nid, sessionId: cid })
          const rcid = typeof n.review?.childId === 'string' ? n.review.childId.trim() : ''
          if (rcid !== '') candidates.push({ threadId: 'review:' + nid, sessionId: rcid })
        }
      } catch { /* 坏板子静默跳过 */ }
    }

    for (const c of candidates) {
      try {
        const evs = readSessionLog(home, c.sessionId)
        if (evs.length === 0) continue
        const extracted = extractChatMessagesFromEvents(evs, { projectDir })
        if (extracted.messages.length === 0) continue
        const existing = readImHistorySnapshot(historyDir, c.threadId)
        const isReview = c.threadId.startsWith('review:')
        const isNonContinuedUnit = c.threadId.startsWith('unit:')
          && !c.sessionId.startsWith('im-unit-')
          && !(existing != null && existing.sessionId === c.sessionId && (existing.continuedFrom?.length ?? 0) > 0)
        const shouldReplace = isReview || isNonContinuedUnit
        if (shouldReplace) {
          if (
            existing == null
            || existing.sessionId !== c.sessionId
            || existing.messages.length !== extracted.messages.length
          ) {
            writeImHistorySnapshot(historyDir, {
              threadId: c.threadId,
              sessionId: c.sessionId,
              messages: extracted.messages,
              metrics: extracted.metrics,
              replace: true,
            })
          }
        } else if (
          existing == null
          || existing.sessionId !== c.sessionId
          || extracted.messages.length > existing.messages.length
        ) {
          writeImHistorySnapshot(historyDir, {
            threadId: c.threadId,
            sessionId: c.sessionId,
            messages: extracted.messages,
            metrics: extracted.metrics,
          })
        }
      } catch { /* 单条补齐失败静默跳过 */ }
    }
    const seedsDir = projectImSeedsDir(projectDir)
    for (const c of candidates) {
      try {
        persistImSessionSeed(seedsDir, {
          threadId: c.threadId,
          sessionId: c.sessionId,
          dshHome: home,
        })
      } catch { /* 单条种子补齐失败静默跳过 */ }
    }
  } catch { /* 整体失败静默跳过 */ }
}

/** 推送全局资产库前补齐存量首页会话清单、本机历史日志与原生种子到 `<dataRoot>/shared/im-home/`（失败静默跳过） */
export function backfillHomeImHistorySnapshots(stateDir: string, dataRoot: string, dshHome?: string): void {
  try {
    const sd = String(stateDir ?? '').trim()
    const dr = String(dataRoot ?? '').trim()
    if (sd === '' || dr === '') return
    const threads = readIdeaThreads(HOME_IM_SCOPE, homeImThreadsFile(sd))
    if (threads.length > 0) {
      mirrorHomeThreadsToShared(sd, dr)
    }
    const home = (dshHome ?? '').trim() || (process.env.DSH_HOME ?? join(homedir(), '.dsh'))
    const historyDir = sharedHomeImHistoryDir(dr)
    for (const t of threads) {
      if (t.sessionId === '') continue
      try {
        const evs = readSessionLog(home, t.sessionId)
        if (evs.length === 0) continue
        const extracted = extractChatMessagesFromEvents(evs)
        if (extracted.messages.length === 0) continue
        const existing = readImHistorySnapshot(historyDir, t.id)
        if (
          existing == null
          || existing.sessionId !== t.sessionId
          || extracted.messages.length > existing.messages.length
        ) {
          writeImHistorySnapshot(historyDir, {
            threadId: t.id,
            sessionId: t.sessionId,
            messages: extracted.messages,
            metrics: extracted.metrics,
          })
        }
      } catch { /* 单条补齐失败静默跳过 */ }
    }
    const seedsDir = sharedHomeImSeedsDir(dr)
    for (const t of threads) {
      if (t.sessionId === '') continue
      try {
        persistImSessionSeed(seedsDir, {
          threadId: t.id,
          sessionId: t.sessionId,
          dshHome: home,
        })
      } catch { /* 单条首页种子补齐失败静默跳过 */ }
    }
  } catch { /* 整体失败静默跳过 */ }
}

/** 增量推送单个项目到 OneDrive（小文件合包 + 大文件独立增量 + 防覆盖版本闸门 + 最后写 manifest） */
export async function pushProject(opts: {
  stateDir: string
  projectDir: string
  projectName?: string
  force?: boolean
  deviceName?: string
  dshHome?: string
  fetchFn?: FetchFn
  retryBaseDelayMs?: number
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
}): Promise<PushProjectResult> {
  assertNotAborted(opts.signal)
  const projectDir = resolve(opts.projectDir)
  if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) {
    throw new CloudSyncError('找不到本地项目目录：' + projectDir, 'PROJECT_NOT_FOUND', 404)
  }
  const rawName = (opts.projectName ?? '').trim() || basename(projectDir)
  const projectName = validateProjectName(safeNamePart(rawName) || rawName)

  emitProgress(opts.onProgress, { phase: 'scanning', done: 0, total: 1, detail: '正在扫描并比对指纹…' })
  const session = await resolveCloudSession(opts.stateDir, opts.fetchFn, opts.retryBaseDelayMs, opts.signal)
  const target = sessionTargetOf(session)
  const remoteRoot = session.remoteRoot
  const scopeRemotePath = `${remoteRoot}/projects/${projectName}`

  const { version: localVersion, displayName: localDisplayName } = readBoardVersionOf(projectDir)
  let localState = readLocalSyncStateForTarget(projectSyncStatePath(projectDir), target)
  const pendingFrom = localState?.pendingRemoteRenameFrom?.trim() ?? ''
  if (pendingFrom !== '' && pendingFrom !== projectName) {
    const renameRes = await renameRemoteProject({
      stateDir: opts.stateDir,
      oldProjectName: pendingFrom,
      newProjectName: projectName,
      projectDir,
      fetchFn: opts.fetchFn,
      retryBaseDelayMs: opts.retryBaseDelayMs,
      signal: opts.signal,
    })
    assertNotAborted(opts.signal)
    if (renameRes.ok) {
      localState = readLocalSyncStateForTarget(projectSyncStatePath(projectDir), target)
    }
  }
  const baseVersion = localState?.baseBoardVersion ?? 0
  const remoteManifest = await cloudFetchRemoteManifest(session, scopeRemotePath, opts.fetchFn, opts.signal, opts.retryBaseDelayMs)

  if (!opts.force && remoteManifest != null) {
    const remoteUpdatedChanged = localState == null || localState.remoteUpdatedAt !== remoteManifest.updatedAt
    if (remoteManifest.boardVersion > baseVersion && remoteUpdatedChanged) {
      return {
        ok: false,
        conflict: true,
        reason: 'remote_newer',
        localVersion,
        remoteVersion: remoteManifest.boardVersion,
        baseVersion,
      }
    }
  }

  assertNotAborted(opts.signal)
  backfillProjectImHistorySnapshots(projectDir, opts.dshHome)
  const localFiles = collectProjectFiles(projectDir)
  const pushed = await executeHybridPush({
    session,
    scopeRemotePath,
    baseDir: projectDir,
    localFiles,
    remoteManifest,
    fetchFn: opts.fetchFn,
    retryBaseDelayMs: opts.retryBaseDelayMs,
    onProgress: opts.onProgress,
    signal: opts.signal,
  })

  // 最后一步才上传 .sync-manifest.json，确保半截中断或取消不破坏远端一致性
  assertNotAborted(opts.signal)
  emitProgress(opts.onProgress, { phase: 'manifest', done: 0, total: 1, detail: '正在确认同步清单…' })
  const updatedAt = new Date().toISOString()
  const manifest: SyncManifest = {
    schema: SYNC_MANIFEST_SCHEMA,
    mode: 'hybrid-zip',
    ...(localDisplayName !== '' ? { displayName: localDisplayName } : {}),
    boardVersion: localVersion,
    updatedAt,
    deviceName: opts.deviceName?.trim() || defaultDeviceName(),
    ...(pushed.bundleSha256 ? { bundleSha256: pushed.bundleSha256 } : {}),
    bundleSize: pushed.bundleSize,
    bundleFileCount: pushed.bundleFileCount,
    files: pushed.manifestFiles,
  }
  await cloudUploadFile(
    session,
    `${scopeRemotePath}/${SYNC_MANIFEST_NAME}`,
    serializeSyncManifest(session.provider, manifest),
    opts.fetchFn,
    opts.retryBaseDelayMs,
    opts.signal,
  )

  if (pushed.cleanupOldBundle) {
    try {
      await cloudDeleteFile(session, `${scopeRemotePath}/${SMALL_BUNDLE_NAME}`, opts.fetchFn, opts.retryBaseDelayMs, opts.signal)
    } catch {
      /* 新清单已生效，废弃 small-bundle.zip 清理偶发失败不阻断本次同步成功 */
    }
  }

  writeLocalSyncStateFile(projectSyncStatePath(projectDir), {
    schema: LOCAL_SYNC_STATE_SCHEMA,
    ...target,
    baseBoardVersion: localVersion,
    remoteUpdatedAt: updatedAt,
    lastSyncAt: updatedAt,
    remoteRoot,
    filesHash: hashManifestFiles(pushed.manifestFiles),
  })

  emitProgress(opts.onProgress, { phase: 'done', done: 1, total: 1, detail: '同步完成' })
  return {
    ok: true,
    projectDir,
    projectName,
    uploaded: pushed.uploadedFiles.length,
    deleted: pushed.deletedFiles.length,
    skipped: pushed.skipped,
    uploadedFiles: pushed.uploadedFiles,
    deletedFiles: pushed.deletedFiles,
    boardVersion: localVersion,
    updatedAt,
  }
}

/** 增量拉取单个云端项目到 `<projectRoot>/<projectName>`（hybrid-zip 极速解包 + 旧版兼容 + 版本闸门 + 路径穿越校验 + 清理跨机 scenario.dir） */
export async function pullProject(opts: {
  stateDir: string
  projectRoot: string
  projectName: string
  projectDir?: string
  force?: boolean
  fetchFn?: FetchFn
  retryBaseDelayMs?: number
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
}): Promise<PullProjectResult> {
  assertNotAborted(opts.signal)
  const projectName = validateProjectName(opts.projectName)
  const projectRoot = resolve(opts.projectRoot)
  const targetDir = opts.projectDir != null && opts.projectDir.trim() !== ''
    ? resolve(opts.projectDir)
    : resolve(projectRoot, projectName)

  if (opts.projectDir == null && !isInsideDir(projectRoot, targetDir)) {
    throw new CloudSyncError('目标项目目录越界：' + projectName, 'PATH_TRAVERSAL', 400)
  }

  emitProgress(opts.onProgress, { phase: 'scanning', done: 0, total: 1, detail: '正在扫描并比对指纹…' })
  const session = await resolveCloudSession(opts.stateDir, opts.fetchFn, opts.retryBaseDelayMs, opts.signal)
  const target = sessionTargetOf(session)
  const remoteRoot = session.remoteRoot
  const scopeRemotePath = `${remoteRoot}/projects/${projectName}`

  const remoteManifest = await cloudFetchRemoteManifest(session, scopeRemotePath, opts.fetchFn, opts.signal, opts.retryBaseDelayMs)
  if (remoteManifest == null) {
    throw new CloudSyncError(`云端找不到项目「${projectName}」的同步清单`, 'REMOTE_NOT_FOUND', 404)
  }

  const localExists = existsSync(targetDir) && statSync(targetDir).isDirectory()
  if (localExists && !opts.force) {
    const { version: localVersion, hasBoard } = readBoardVersionOf(targetDir)
    const localState = readLocalSyncStateForTarget(projectSyncStatePath(targetDir), target)
    const baseVersion = localState?.baseBoardVersion ?? 0
    if (hasBoard && localVersion > baseVersion) {
      return {
        ok: false,
        conflict: true,
        reason: 'local_newer',
        localVersion,
        remoteVersion: remoteManifest.boardVersion,
        baseVersion,
      }
    }
  }

  assertNotAborted(opts.signal)
  const targetDirExistedBefore = existsSync(targetDir)
  mkdirSync(targetDir, { recursive: true })
  const localFiles = collectProjectFiles(targetDir)

  let stage2Entered = false
  let pulled: HybridPullResult
  try {
    pulled = await executeHybridPull({
      session,
      scopeRemotePath,
      baseDir: targetDir,
      stagingParentDir: join(targetDir, '.plan-board'),
      localFiles,
      remoteManifest,
      shouldSkipFile: shouldSkipProjectEntry,
      missingLabel: '云端缺少清单声明的文件',
      fetchFn: opts.fetchFn,
      retryBaseDelayMs: opts.retryBaseDelayMs,
      onProgress: opts.onProgress,
      signal: opts.signal,
      onBeforeCommit: () => { stage2Entered = true },
    })
  } catch (err) {
    if (!targetDirExistedBefore && !stage2Entered) {
      try { rmSync(targetDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    throw err
  }

  // 阶段二已提交本地文件，后续清理跨机 scenario.dir 与写入 sync-state.json 一气呵成完成
  emitProgress(opts.onProgress, { phase: 'manifest', done: 0, total: 1, detail: '正在确认同步清单…' })
  const boardHit = readBoardJsonOf(targetDir)
  if (boardHit != null && boardHit.board.scenario != null && 'dir' in boardHit.board.scenario) {
    delete boardHit.board.scenario.dir
    writeFileSyncRetry(boardHit.path, JSON.stringify(boardHit.board, null, 2), 'utf8')
  }

  const finalBoardVersion = boardHit != null && typeof boardHit.board.version === 'number'
    ? boardHit.board.version
    : remoteManifest.boardVersion

  const finalFiles = collectProjectFiles(targetDir)
  writeLocalSyncStateFile(projectSyncStatePath(targetDir), {
    schema: LOCAL_SYNC_STATE_SCHEMA,
    ...target,
    baseBoardVersion: finalBoardVersion,
    remoteUpdatedAt: remoteManifest.updatedAt,
    lastSyncAt: new Date().toISOString(),
    remoteRoot,
    filesHash: hashManifestFiles(finalFiles),
  })

  emitProgress(opts.onProgress, { phase: 'done', done: 1, total: 1, detail: '同步完成' })
  return {
    ok: true,
    projectDir: targetDir,
    projectName,
    downloaded: pulled.downloadedFiles.length,
    deleted: pulled.deletedFiles.length,
    skipped: pulled.skipped,
    downloadedFiles: pulled.downloadedFiles,
    deletedFiles: pulled.deletedFiles,
    boardVersion: finalBoardVersion,
  }
}

/** 增量推送全局资产库（scenarios / library / formats / covers / deliverables / shared） */
export async function pushAssets(opts: {
  stateDir: string
  dataRoot: string
  force?: boolean
  deviceName?: string
  dshHome?: string
  fetchFn?: FetchFn
  retryBaseDelayMs?: number
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
}): Promise<PushAssetsResult> {
  assertNotAborted(opts.signal)
  const dataRoot = resolve(opts.dataRoot)
  emitProgress(opts.onProgress, { phase: 'scanning', done: 0, total: 1, detail: '正在扫描并比对指纹…' })
  const session = await resolveCloudSession(opts.stateDir, opts.fetchFn, opts.retryBaseDelayMs, opts.signal)
  const target = sessionTargetOf(session)
  const remoteRoot = session.remoteRoot
  const scopeRemotePath = `${remoteRoot}/assets`

  const stateFile = assetsSyncStatePath(opts.stateDir)
  const localState = readLocalSyncStateForTarget(stateFile, target)
  const baseVersion = localState?.baseBoardVersion ?? 0
  const remoteManifest = await cloudFetchRemoteManifest(session, scopeRemotePath, opts.fetchFn, opts.signal, opts.retryBaseDelayMs)

  if (!opts.force && remoteManifest != null) {
    const remoteUpdatedChanged = localState == null || localState.remoteUpdatedAt !== remoteManifest.updatedAt
    if (remoteManifest.boardVersion > baseVersion && remoteUpdatedChanged) {
      return {
        ok: false,
        conflict: true,
        reason: 'remote_newer',
        localVersion: baseVersion,
        remoteVersion: remoteManifest.boardVersion,
        baseVersion,
      }
    }
  }

  assertNotAborted(opts.signal)
  const resolvedDshHome = (opts.dshHome ?? '').trim() || (process.env.DSH_HOME ?? join(homedir(), '.dsh'))
  backfillHomeImHistorySnapshots(opts.stateDir, dataRoot, opts.dshHome)
  mirrorLegacyAsrConfigToShared(opts.stateDir, dataRoot)
  try { mirrorLocalAiBillingToShared(opts.stateDir, dataRoot) } catch { /* 轻量 AI 账单镜像失败不阻塞资产推送 */ }
  try { mirrorLocalImBillingSnapshotsToShared(opts.stateDir, dataRoot, { dshHome: resolvedDshHome }) } catch { /* IM 账单快照镜像失败不阻塞资产推送 */ }
  try { mirrorObsBillingToShared(opts.stateDir, dataRoot) } catch { /* OBS 账单镜像失败不阻塞资产推送 */ }
  const localFiles = collectAssetFiles(dataRoot)
  const pushed = await executeHybridPush({
    session,
    scopeRemotePath,
    baseDir: dataRoot,
    localFiles,
    remoteManifest,
    fetchFn: opts.fetchFn,
    retryBaseDelayMs: opts.retryBaseDelayMs,
    onProgress: opts.onProgress,
    signal: opts.signal,
  })

  assertNotAborted(opts.signal)
  emitProgress(opts.onProgress, { phase: 'manifest', done: 0, total: 1, detail: '正在确认同步清单…' })
  const changed = pushed.uploadedFiles.length > 0
    || pushed.deletedFiles.length > 0
    || pushed.cleanupOldBundle
    || pushed.blobUploadedCount > 0
    || remoteManifest == null
  const nextVersion = changed
    ? Math.max(remoteManifest?.boardVersion ?? 0, baseVersion) + 1
    : (remoteManifest?.boardVersion ?? baseVersion)
  const updatedAt = new Date().toISOString()

  const manifest: SyncManifest = {
    schema: SYNC_MANIFEST_SCHEMA,
    mode: 'hybrid-zip',
    boardVersion: nextVersion,
    updatedAt,
    deviceName: opts.deviceName?.trim() || defaultDeviceName(),
    ...(pushed.bundleSha256 ? { bundleSha256: pushed.bundleSha256 } : {}),
    bundleSize: pushed.bundleSize,
    bundleFileCount: pushed.bundleFileCount,
    files: pushed.manifestFiles,
  }
  await cloudUploadFile(
    session,
    `${scopeRemotePath}/${SYNC_MANIFEST_NAME}`,
    serializeSyncManifest(session.provider, manifest),
    opts.fetchFn,
    opts.retryBaseDelayMs,
    opts.signal,
  )

  if (pushed.cleanupOldBundle) {
    try {
      await cloudDeleteFile(session, `${scopeRemotePath}/${SMALL_BUNDLE_NAME}`, opts.fetchFn, opts.retryBaseDelayMs, opts.signal)
    } catch {
      /* 新清单已生效，废弃 small-bundle.zip 清理偶发失败不阻断本次同步成功 */
    }
  }

  writeLocalSyncStateFile(stateFile, {
    schema: LOCAL_SYNC_STATE_SCHEMA,
    ...target,
    baseBoardVersion: nextVersion,
    remoteUpdatedAt: updatedAt,
    lastSyncAt: updatedAt,
    remoteRoot,
    filesHash: hashManifestFiles(pushed.manifestFiles),
  })

  emitProgress(opts.onProgress, { phase: 'done', done: 1, total: 1, detail: '同步完成' })
  return {
    ok: true,
    uploaded: pushed.uploadedFiles.length,
    deleted: pushed.deletedFiles.length,
    skipped: pushed.skipped,
    uploadedFiles: pushed.uploadedFiles,
    deletedFiles: pushed.deletedFiles,
    boardVersion: nextVersion,
    updatedAt,
  }
}

/** 增量拉取全局资产库到 `<dataRoot>` */
export async function pullAssets(opts: {
  stateDir: string
  dataRoot: string
  force?: boolean
  fetchFn?: FetchFn
  retryBaseDelayMs?: number
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
}): Promise<PullAssetsResult> {
  assertNotAborted(opts.signal)
  const dataRoot = resolve(opts.dataRoot)
  emitProgress(opts.onProgress, { phase: 'scanning', done: 0, total: 1, detail: '正在扫描并比对指纹…' })
  const session = await resolveCloudSession(opts.stateDir, opts.fetchFn, opts.retryBaseDelayMs, opts.signal)
  const target = sessionTargetOf(session)
  const remoteRoot = session.remoteRoot
  const scopeRemotePath = `${remoteRoot}/assets`

  const remoteManifest = await cloudFetchRemoteManifest(session, scopeRemotePath, opts.fetchFn, opts.signal, opts.retryBaseDelayMs)
  if (remoteManifest == null) {
    throw new CloudSyncError('云端尚无全局资产库同步清单', 'REMOTE_NOT_FOUND', 404)
  }

  const stateFile = assetsSyncStatePath(opts.stateDir)
  const localState = readLocalSyncStateForTarget(stateFile, target)
  const localFiles = collectAssetFiles(dataRoot)
  const localHash = hashManifestFiles(localFiles)

  if (!opts.force) {
    if (localState != null) {
      const localChanged = localState.filesHash != null && localHash !== localState.filesHash
      if (localChanged) {
        return {
          ok: false,
          conflict: true,
          reason: 'local_newer',
          localVersion: localState.baseBoardVersion,
          remoteVersion: remoteManifest.boardVersion,
          baseVersion: localState.baseBoardVersion,
        }
      }
    } else if (Object.keys(localFiles).length > 0 && localHash !== hashManifestFiles(remoteManifest.files)) {
      return {
        ok: false,
        conflict: true,
        reason: 'local_newer',
        localVersion: 1,
        remoteVersion: remoteManifest.boardVersion,
        baseVersion: 0,
      }
    }
  }

  assertNotAborted(opts.signal)
  const dataRootExistedBefore = existsSync(dataRoot)
  mkdirSync(dataRoot, { recursive: true })

  let stage2Entered = false
  let pulled: HybridPullResult
  try {
    pulled = await executeHybridPull({
      session,
      scopeRemotePath,
      baseDir: dataRoot,
      stagingParentDir: dataRoot,
      localFiles,
      remoteManifest,
      shouldSkipFile: shouldSkipAssetEntry,
      missingLabel: '云端缺少资产文件',
      fetchFn: opts.fetchFn,
      retryBaseDelayMs: opts.retryBaseDelayMs,
      onProgress: opts.onProgress,
      signal: opts.signal,
      onBeforeCommit: () => { stage2Entered = true },
    })
  } catch (err) {
    if (!dataRootExistedBefore && !stage2Entered) {
      try { rmSync(dataRoot, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    throw err
  }

  if (opts.stateDir.trim() !== '' && existsSync(sharedHomeImThreadsFile(dataRoot))) {
    try { syncHomeThreadsFromShared(opts.stateDir, dataRoot) } catch { /* 首页会话合并失败不阻塞资产拉取 */ }
  }
  if (opts.stateDir.trim() !== '') {
    try { syncObsBillingConfigFromShared(opts.stateDir, dataRoot) } catch { /* OBS 计费配置合并失败不阻塞资产拉取 */ }
  }
  emitProgress(opts.onProgress, { phase: 'manifest', done: 0, total: 1, detail: '正在确认同步清单…' })
  const finalFiles = collectAssetFiles(dataRoot)
  writeLocalSyncStateFile(stateFile, {
    schema: LOCAL_SYNC_STATE_SCHEMA,
    ...target,
    baseBoardVersion: remoteManifest.boardVersion,
    remoteUpdatedAt: remoteManifest.updatedAt,
    lastSyncAt: new Date().toISOString(),
    remoteRoot,
    filesHash: hashManifestFiles(finalFiles),
  })

  emitProgress(opts.onProgress, { phase: 'done', done: 1, total: 1, detail: '同步完成' })
  return {
    ok: true,
    downloaded: pulled.downloadedFiles.length,
    deleted: pulled.deletedFiles.length,
    skipped: pulled.skipped,
    downloadedFiles: pulled.downloadedFiles,
    deletedFiles: pulled.deletedFiles,
    boardVersion: remoteManifest.boardVersion,
  }
}
