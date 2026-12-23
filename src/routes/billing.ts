/**
 * 全域 AI 账单 HTTP 路由（adapter 层）：
 *  - `GET /billing/summary?range=today|7d|month|all&provider=&modelKey=`：返回双源聚合账单 JSON（含 byModel / byProvider 与筛选联动）；
 *  - `GET /billing/export-csv?range=today|7d|month|all&provider=&modelKey=`：导出带 UTF-8 BOM 的标准脱敏 CSV 报表（含渠道与计费口径列）；
 *  - `POST /billing/model-pricing`：保存或恢复外接模型/渠道自定义单价规则并即时返回刷新后的账单；
 *  - `POST /billing/obs-config`：保存华为云 OBS 费用估算单价与资源包配置；
 *  - `POST /billing/obs-refresh-storage`：实时列举华为云 OBS 当前同步根目录并刷新存储容量快照。
 */
import {
  bjDateKey,
  buildBillingSummary,
  formatBillingCsv,
  normalizeBillingRange,
  normalizeModelPricingTargetKey,
  saveModelPricingRule,
} from '../billing.js'
import type { ModelPriceRule } from '../usage.js'
import {
  buildObsBillingSummaryForState,
  CloudSyncError,
  getCloudStatus,
  type ObsBillingConfig,
  type ObsStorageTier,
  refreshObsStorageSnapshot,
  saveObsBillingConfig,
} from '../cloudsync.js'
import {
  assetRootOf,
  errText,
  loopback,
  readBody,
  sameOrigin,
  sendErr,
  sendJson,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'

function parseOptionalNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim())
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

async function readHostProviderNamesSafe(deps: RouteDeps): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  try {
    const llm = typeof deps.driver?.resolve === 'function'
      ? (deps.driver.resolve('llm') as { listProviders?: () => Promise<Array<{ id?: unknown; name?: unknown }>> | Array<{ id?: unknown; name?: unknown }> } | undefined)
      : undefined
    if (llm == null || typeof llm.listProviders !== 'function') return out
    const list = await new Promise<unknown>((resolveP) => {
      let done = false
      const timer = setTimeout(() => { if (!done) { done = true; resolveP([]) } }, 800)
      if (typeof (timer as { unref?: () => void }).unref === 'function') (timer as { unref: () => void }).unref()
      Promise.resolve()
        .then(() => llm.listProviders!())
        .then(
          (v) => { if (!done) { done = true; clearTimeout(timer); resolveP(v) } },
          () => { if (!done) { done = true; clearTimeout(timer); resolveP([]) } },
        )
    })
    if (!Array.isArray(list)) return out
    for (const item of list) {
      if (item == null || typeof item !== 'object') continue
      const id = typeof (item as { id?: unknown }).id === 'string' ? (item as { id: string }).id.trim().toLowerCase() : ''
      const name = typeof (item as { name?: unknown }).name === 'string' ? (item as { name: string }).name.trim() : ''
      if (id !== '' && name !== '') out[id] = name
    }
  } catch { /* 静默忽略宿主渠道名拉取失败 */ }
  return out
}

function readCloudObsSummarySafe(
  stateDir: string,
  range: ReturnType<typeof normalizeBillingRange>,
  dataRoot: string,
) {
  try {
    const st = getCloudStatus(stateDir)
    if (st.provider === 'huawei-obs' && st.connected === true) {
      return buildObsBillingSummaryForState(stateDir, range, undefined, dataRoot)
    }
    return null
  } catch {
    return null
  }
}

export function createBillingHandlers(deps: RouteDeps): RouteHandler[] {
  const dataRoot = assetRootOf(deps)
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/billing/summary',
      run: async (req, res, u) => {
        if (!loopback(req)) return sendErr(res, 403, '仅限本机访问')
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        try {
          const range = normalizeBillingRange(u.searchParams.get('range'))
          const providerFilter = u.searchParams.get('provider') ?? undefined
          const modelKeyFilter = u.searchParams.get('modelKey') ?? undefined
          const providerNames = await readHostProviderNamesSafe(deps)
          const summary = buildBillingSummary({
            stateDir: deps.stateDir,
            dataRoot,
            range,
            dshHome: deps.dshHome,
            readSessionEvents: deps.readSessionEvents,
            providerFilter,
            modelKeyFilter,
            providerNames,
          })
          const cloudObs = readCloudObsSummarySafe(deps.stateDir, range, dataRoot)
          return sendJson(res, 200, { ok: true, ...summary, cloudObs })
        } catch (e) {
          return sendErr(res, 500, '读取 AI 账单失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/billing/model-pricing',
      run: async (req, res) => {
        if (!loopback(req)) return sendErr(res, 403, '仅限本机访问')
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, '请求体不是合法 JSON')
        try {
          const targetKey = normalizeModelPricingTargetKey(body.targetKey)
          if (targetKey === '') {
            return sendErr(res, 400, '缺少有效的模型或渠道标识（targetKey）')
          }
          const mode = typeof body.mode === 'string' ? body.mode.trim() : ''
          let rule: ModelPriceRule | null = null
          if (mode === 'default') {
            rule = null
          } else if (mode === 'unpriced') {
            rule = { mode: 'unpriced' }
          } else if (mode === 'custom') {
            const inputPerM = parseOptionalNumber(body.inputPerM)
            const cacheHitPerM = parseOptionalNumber(body.cacheHitPerM)
            const outputPerM = parseOptionalNumber(body.outputPerM)
            const rawIn = body.inputPerM !== undefined && body.inputPerM !== ''
            const rawHit = body.cacheHitPerM !== undefined && body.cacheHitPerM !== ''
            const rawOut = body.outputPerM !== undefined && body.outputPerM !== ''
            if (
              (rawIn && (inputPerM === undefined || inputPerM < 0))
              || (rawHit && (cacheHitPerM === undefined || cacheHitPerM < 0))
              || (rawOut && (outputPerM === undefined || outputPerM < 0))
              || (!rawIn && !rawHit && !rawOut)
            ) {
              return sendErr(res, 400, '自定义单价必须为非负有效数字（元/百万 Token）')
            }
            rule = {
              mode: 'custom',
              inputPerM: inputPerM ?? 0,
              cacheHitPerM: cacheHitPerM ?? 0,
              outputPerM: outputPerM ?? 0,
            }
          } else {
            return sendErr(res, 400, '无效的计费口径模式（仅支持 default / unpriced / custom）')
          }

          saveModelPricingRule(deps.stateDir, { targetKey, rule }, dataRoot)
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          const range = normalizeBillingRange(body.range)
          const providerFilter = typeof body.provider === 'string' ? body.provider : undefined
          const modelKeyFilter = typeof body.modelKey === 'string' ? body.modelKey : undefined
          const providerNames = await readHostProviderNamesSafe(deps)
          const summary = buildBillingSummary({
            stateDir: deps.stateDir,
            dataRoot,
            range,
            dshHome: deps.dshHome,
            readSessionEvents: deps.readSessionEvents,
            providerFilter,
            modelKeyFilter,
            providerNames,
          })
          const cloudObs = readCloudObsSummarySafe(deps.stateDir, range, dataRoot)
          return sendJson(res, 200, { ok: true, ...summary, cloudObs })
        } catch (e) {
          return sendErr(res, 500, '保存模型自定义单价失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/billing/obs-config',
      run: async (req, res) => {
        if (!loopback(req)) return sendErr(res, 403, '仅限本机访问')
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, '请求体不是合法 JSON')
        try {
          const range = normalizeBillingRange(body.range)
          const patch: Partial<ObsBillingConfig> = {}
          if (body.storageTier === 'single-az' || body.storageTier === 'multi-az') {
            patch.storageTier = body.storageTier as ObsStorageTier
          }
          const storagePrice = parseOptionalNumber(body.storagePricePerGbMonth)
          if (storagePrice !== undefined) patch.storagePricePerGbMonth = storagePrice
          const egressPrice = parseOptionalNumber(body.egressPricePerGb)
          if (egressPrice !== undefined) patch.egressPricePerGb = egressPrice
          const readPrice = parseOptionalNumber(body.readReqPricePer10k)
          if (readPrice !== undefined) patch.readReqPricePer10k = readPrice
          const writePrice = parseOptionalNumber(body.writeReqPricePer10k)
          if (writePrice !== undefined) patch.writeReqPricePer10k = writePrice
          const storagePack = parseOptionalNumber(body.storagePackGb)
          if (storagePack !== undefined) patch.storagePackGb = storagePack
          const egressPack = parseOptionalNumber(body.egressPackGbPerMonth)
          if (egressPack !== undefined) patch.egressPackGbPerMonth = egressPack

          saveObsBillingConfig(deps.stateDir, patch, dataRoot)
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          const cloudObs = readCloudObsSummarySafe(deps.stateDir, range, dataRoot)
          return sendJson(res, 200, { ok: true, cloudObs })
        } catch (e) {
          return sendErr(res, 500, '保存华为云 OBS 计费配置失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/billing/obs-refresh-storage',
      run: async (req, res) => {
        if (!loopback(req)) return sendErr(res, 403, '仅限本机访问')
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, '请求体不是合法 JSON')
        try {
          const st = getCloudStatus(deps.stateDir)
          if (st.provider !== 'huawei-obs' || st.connected !== true) {
            return sendErr(res, 400, '当前未连接华为云 OBS，无法校准云端容量')
          }
          const range = normalizeBillingRange(body.range)
          await refreshObsStorageSnapshot(deps.stateDir, deps.cloudFetch, undefined, dataRoot)
          const cloudObs = buildObsBillingSummaryForState(deps.stateDir, range, undefined, dataRoot)
          return sendJson(res, 200, { ok: true, cloudObs })
        } catch (e) {
          if (e instanceof CloudSyncError) {
            return sendErr(res, e.status || 500, e.message)
          }
          return sendErr(res, 500, '校准华为云 OBS 云端容量失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/billing/export-csv',
      run: async (req, res, u) => {
        if (!loopback(req)) return sendErr(res, 403, '仅限本机访问')
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        try {
          const range = normalizeBillingRange(u.searchParams.get('range'))
          const providerFilter = u.searchParams.get('provider') ?? undefined
          const modelKeyFilter = u.searchParams.get('modelKey') ?? undefined
          const providerNames = await readHostProviderNamesSafe(deps)
          const summary = buildBillingSummary({
            stateDir: deps.stateDir,
            dataRoot,
            range,
            dshHome: deps.dshHome,
            readSessionEvents: deps.readSessionEvents,
            providerFilter,
            modelKeyFilter,
            providerNames,
            maxRecent: 5000,
          })
          const csv = formatBillingCsv(summary)
          const stamp = bjDateKey(summary.generatedAt)
          const fileName = `ai-billing-${range}-${stamp}.csv`
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'cache-control': 'no-store',
            'content-disposition': `attachment; filename="${fileName}"`,
          })
          res.end(Buffer.from(csv, 'utf8'))
        } catch (e) {
          return sendErr(res, 500, '导出 AI 账单 CSV 失败：' + errText(e))
        }
      },
    },
  ]
}
