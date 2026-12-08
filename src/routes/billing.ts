/**
 * 全域 AI 账单 HTTP 路由（adapter 层）：
 *  - `GET /billing/summary?range=today|7d|month|all`：返回双源聚合账单 JSON（totals / byCategory / byProject / daily / recent / disclaimer）；
 *  - `GET /billing/export-csv?range=today|7d|month|all`：导出带 UTF-8 BOM 的标准脱敏 CSV 报表。
 */
import {
  bjDateKey,
  buildBillingSummary,
  formatBillingCsv,
  normalizeBillingRange,
} from '../billing.js'
import {
  errText,
  loopback,
  sameOrigin,
  sendErr,
  sendJson,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'

export function createBillingHandlers(deps: RouteDeps): RouteHandler[] {
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/billing/summary',
      run: async (req, res, u) => {
        if (!loopback(req)) return sendErr(res, 403, '仅限本机访问')
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        try {
          const range = normalizeBillingRange(u.searchParams.get('range'))
          const summary = buildBillingSummary({
            stateDir: deps.stateDir,
            range,
            dshHome: deps.dshHome,
            readSessionEvents: deps.readSessionEvents,
          })
          return sendJson(res, 200, { ok: true, ...summary })
        } catch (e) {
          return sendErr(res, 500, '读取 AI 账单失败：' + errText(e))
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
          const summary = buildBillingSummary({
            stateDir: deps.stateDir,
            range,
            dshHome: deps.dshHome,
            readSessionEvents: deps.readSessionEvents,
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
