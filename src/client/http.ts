/**
 * 客户端 HTTP 小工具（v0.29.0 从 index.ts 抽出，供版本中心/导入页共用）。
 *
 * 只做三件事：拼 API 前缀、GET/POST 取 JSON、把"不是 JSON 的响应"转成可读错误。
 * 不依赖 node:，可以安全打进浏览器包。
 */

export const API = '/_dsh/dsh-plugin-solution'

/**
 * 解析响应体：**不是 JSON 才抛错**（网关 502 / HTML 错误页 → 可读文案，而不是 `Unexpected token '<'`）。
 *
 * 非 2xx 但**是** JSON 时照旧把对象交给调用方（服务端错误响应都带 `{ok:false,error}`，
 * 调用点自己的 `j.ok !== true` 分支要保持原样）；只有当对象里没带 `error` 时，才补一条 `HTTP <status>`
 * —— 这样原来 `String(j.error ?? ('HTTP ' + r.status))` 里的状态码不会因为收口而丢掉。
 */
export async function bodyOf<T>(r: Response): Promise<T> {
  const text = await r.text()
  let j: unknown
  try {
    j = JSON.parse(text) as unknown
  } catch {
    // v0.34.7：空响应（宿主 404/网关 502 的裸状态行）也要能读懂，别只留一个冒号
    throw new Error('HTTP ' + r.status + '：' + (text.trim() === '' ? '（空响应）' : text.slice(0, 120)))
  }
  if (j != null && typeof j === 'object' && !Array.isArray(j)) {
    const o = j as Record<string, unknown>
    if ((o.error == null || o.error === '') && (r.status < 200 || r.status >= 300)) o.error = 'HTTP ' + r.status
  }
  return j as T
}

/** GET 并解析 JSON：响应不是 JSON（网关 502/HTML 错误页）时抛可读错误 */
export async function apiGet<T>(url: string): Promise<T> {
  return bodyOf<T>(await fetch(url))
}

/** POST JSON 并解析 JSON */
export async function apiPost<T>(url: string, body: unknown): Promise<T> {
  return bodyOf<T>(await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
}
