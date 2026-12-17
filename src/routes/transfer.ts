/**
 * 场景包 & 项目交接包 `.zip` 导入导出 HTTP 路由（M6 / Phase 4 · 需求 #1）：
 *  - GET  /transfer/scenario/export   下载自包含场景 .zip 包
 *  - POST /transfer/scenario/dry-run  场景包导入预演（返回新增/相同/冲突节点及逐行差异）
 *  - POST /transfer/scenario/import   按冲突三选一策略确认落盘场景包并重算清单
 *  - GET  /transfer/project/export    下载全量项目交接 .zip 包（含依赖场景快照）
 *  - POST /transfer/project/import    导入项目交接包到 projectRoot 并自动注册依赖场景
 */
import { join } from 'node:path'

import { safeNamePart } from '../cover.js'
import {
  applyScenarioImport,
  dryRunScenarioImport,
  exportCoverZip,
  exportDeliverableZip,
  exportFormatZip,
  exportProjectZip,
  exportScenarioZip,
  exportSkillZip,
  importCoverZip,
  importDeliverableZip,
  importFormatZip,
  importProjectZip,
  importSkillZip,
  type ConflictStrategy,
  type SkillImportStrategy,
} from '../transfer.js'
import { rememberProject } from './dialogs.js'
import {
  assetRootOf,
  errText,
  isUncPath,
  projectOf,
  readBody,
  sameOrigin,
  sendErr,
  sendJson,
  type Req,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'

const MAX_PROJECT_ZIP_BYTES = 512 * 1024 * 1024
const MAX_TEMPLATE_ZIP_BYTES = 80 * 1024 * 1024

function parseExportIds(u: URL): string[] | undefined {
  const out: string[] = []
  for (const v of u.searchParams.getAll('id')) {
    const t = v.trim()
    if (t !== '' && !out.includes(t)) out.push(t)
  }
  const idsParam = (u.searchParams.get('ids') ?? '').trim()
  if (idsParam !== '') {
    for (const part of idsParam.split(',')) {
      const t = part.trim()
      if (t !== '' && !out.includes(t)) out.push(t)
    }
  }
  return out.length > 0 ? out : undefined
}

function parseBoolQuery(u: URL, key: string): boolean {
  const v = (u.searchParams.get(key) ?? '').trim().toLowerCase()
  return v === '1' || v === 'true'
}

function sendZipDownload(res: { writeHead(status: number, headers: Record<string, string>): void; end(data?: Buffer | string): void }, zip: Buffer, fname: string): void {
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(fname),
  })
  res.end(zip)
}

async function readTemplateZipUpload(
  req: Req,
  u: URL,
  label: string,
): Promise<{ ok: true; buf: Buffer; overwrite: boolean; strategy?: string } | { ok: false; status: number; error: string; extra?: Record<string, unknown> }> {
  const ct = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'].trim().toLowerCase() : ''
  const isBinary = ct.includes('application/zip') || ct.includes('application/octet-stream')
  if (!sameOrigin(req, { allowBinary: isBinary })) {
    return { ok: false, status: 403, error: '跨站请求被拒绝' }
  }
  const queryStrategy = (u.searchParams.get('strategy') ?? '').trim().toLowerCase()
  if (isBinary) {
    const rawLen = Number(req.headers['content-length'])
    if (Number.isFinite(rawLen) && rawLen > MAX_TEMPLATE_ZIP_BYTES) {
      return { ok: false, status: 413, error: `${label}超过 80MB 上限`, extra: { code: 'BODY_TOO_LARGE' } }
    }
    let buf: Buffer | null
    try {
      buf = await readRawBody(req, MAX_TEMPLATE_ZIP_BYTES)
    } catch (e) {
      if ((e as { code?: string }).code === 'BODY_TOO_LARGE') {
        return { ok: false, status: 413, error: errText(e), extra: { code: 'BODY_TOO_LARGE' } }
      }
      return { ok: false, status: 400, error: `读取${label}失败：` + errText(e) }
    }
    if (buf == null || buf.length === 0) return { ok: false, status: 400, error: '未收到有效的 ZIP 文件内容' }
    const ow = (u.searchParams.get('overwrite') ?? '').trim().toLowerCase()
    const overwrite = ow === '1' || ow === 'true'
    return { ok: true, buf, overwrite, ...(queryStrategy !== '' ? { strategy: queryStrategy } : {}) }
  }

  const body = await readBody(req, MAX_TEMPLATE_ZIP_BYTES)
  if (body == null) return { ok: false, status: 400, error: 'JSON 体非法或超过 80MB 上限' }
  try {
    const buf = decodeBase64Zip(body.dataBase64 ?? body.data)
    const bodyStrategy = typeof body.strategy === 'string' ? body.strategy.trim().toLowerCase() : ''
    const strategy = bodyStrategy !== '' ? bodyStrategy : queryStrategy
    return { ok: true, buf, overwrite: body.overwrite === true, ...(strategy !== '' ? { strategy } : {}) }
  } catch (e) {
    return { ok: false, status: 400, error: errText(e) }
  }
}

function readRawBody(req: Req, limit: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const anyReq = req as unknown as { on(e: string, fn: (x?: unknown) => void): void; destroy?(): void }
    const ok = (v: Buffer | null): void => { if (!done) { done = true; resolve(v) } }
    const fail = (e: unknown): void => { if (!done) { done = true; reject(e) } }
    anyReq.on('data', (c?: unknown) => {
      if (done) return
      const buf = Buffer.isBuffer(c) ? c : (c instanceof Uint8Array ? Buffer.from(c) : Buffer.from(String(c)))
      size += buf.length
      if (size > limit) {
        fail(Object.assign(new Error(`项目交接包超过上限（最大 ${Math.round(limit / (1024 * 1024))}MB）`), { code: 'BODY_TOO_LARGE' }))
        try { anyReq.destroy?.() } catch { /* ignore */ }
        return
      }
      chunks.push(buf)
    })
    anyReq.on('end', () => {
      if (done) return
      ok(Buffer.concat(chunks))
    })
    anyReq.on('error', () => ok(null))
    anyReq.on('aborted', () => ok(null))
  })
}

function decodeBase64Zip(raw: unknown): Buffer {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (s === '') throw new Error('缺少 dataBase64（ZIP 文件内容）')
  const comma = s.indexOf(',')
  const b64 = s.startsWith('data:') && comma >= 0 ? s.slice(comma + 1) : s
  return Buffer.from(b64, 'base64')
}

function parseResolutions(raw: unknown): Record<string, ConflictStrategy> {
  const out: Record<string, ConflictStrategy> = {}
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === 'keep' || v === 'overwrite' || v === 'rename') out[k] = v
  }
  return out
}

export function createTransferHandlers(deps: RouteDeps): RouteHandler[] {
  const dataRoot = assetRootOf(deps)
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/transfer/scenario/export',
      run: async (_req, res, u) => {
        const idOrDir = (u.searchParams.get('id') ?? u.searchParams.get('dir') ?? '').trim()
        if (idOrDir === '') return sendErr(res, 400, '需要 id 或 dir（场景标识）')
        try {
          const { zip, manifest } = exportScenarioZip(dataRoot, idOrDir)
          const fname = (safeNamePart(manifest.scenarioName || manifest.scenarioId) || 'scenario') + '.scenario.zip'
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(fname),
          })
          res.end(zip)
        } catch (e) {
          return sendErr(res, 400, '导出场景包失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/transfer/scenario/dry-run',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 60e6)
        if (body == null) return sendErr(res, 400, 'JSON 体非法或超过 60MB 上限')
        try {
          const buf = decodeBase64Zip(body.dataBase64 ?? body.data)
          const scenarioId = typeof body.scenarioId === 'string' ? body.scenarioId.trim() : undefined
          const result = dryRunScenarioImport(dataRoot, buf, scenarioId, deps.hostSkillsRoot)
          return sendJson(res, 200, { ok: true, ...result })
        } catch (e) {
          return sendErr(res, 400, '场景包预演失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/transfer/scenario/import',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 60e6)
        if (body == null) return sendErr(res, 400, 'JSON 体非法或超过 60MB 上限')
        try {
          const buf = decodeBase64Zip(body.dataBase64 ?? body.data)
          const scenarioId = typeof body.scenarioId === 'string' ? body.scenarioId.trim() : undefined
          const scenarioName = typeof body.scenarioName === 'string' ? body.scenarioName.trim() : undefined
          const resolutions = parseResolutions(body.resolutions)
          const renameTag = typeof body.renameTag === 'string' ? body.renameTag : undefined
          const syncSkillsToHost = body.syncSkillsToHost === true
          const overwriteSkills = typeof body.overwriteSkills === 'boolean' ? body.overwriteSkills : false
          const result = applyScenarioImport(dataRoot, buf, {
            scenarioId,
            scenarioName,
            resolutions,
            ...(renameTag !== undefined ? { renameTag } : {}),
            hostSkillsRoot: deps.hostSkillsRoot,
            syncSkillsToHost,
            overwriteSkills,
          })
          if ((result.writtenSkills?.length ?? 0) > 0) {
            try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          }
          return sendJson(res, 200, { ok: true, ...result })
        } catch (e) {
          return sendErr(res, 400, '导入场景包失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/transfer/project/export',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog（项目目录绝对路径）')
        const rawInc = (u.searchParams.get('includeDeliverables') ?? '').trim().toLowerCase()
        const includeDeliverables = rawInc !== '0' && rawInc !== 'false'
        const rawHist = (u.searchParams.get('includeHistory') ?? '').trim().toLowerCase()
        const includeHistory = rawHist === '1' || rawHist === 'true'
        try {
          const { zip, manifest } = exportProjectZip(project, dataRoot, {
            includeDeliverables,
            includeHistory,
            ...(deps.hostSkillsRoot ? { skillsRoots: [deps.hostSkillsRoot] } : {}),
          })
          const fname = (safeNamePart(manifest.projectName) || 'project') + '.project.zip'
          sendZipDownload(res, zip, fname)
        } catch (e) {
          return sendErr(res, 400, '导出项目交接包失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/transfer/project/import',
      run: async (req, res, u) => {
        const ct = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'].trim().toLowerCase() : ''
        const isBinary = ct.includes('application/zip') || ct.includes('application/octet-stream')
        if (!sameOrigin(req, { allowBinary: isBinary })) return sendErr(res, 403, '跨站请求被拒绝')

        if (isBinary) {
          const rawLen = Number(req.headers['content-length'])
          if (Number.isFinite(rawLen) && rawLen > MAX_PROJECT_ZIP_BYTES) {
            return sendErr(res, 413, '项目交接包超过 512MB 上限', { code: 'BODY_TOO_LARGE' })
          }
          let buf: Buffer | null
          try {
            buf = await readRawBody(req, MAX_PROJECT_ZIP_BYTES)
          } catch (e) {
            if ((e as { code?: string }).code === 'BODY_TOO_LARGE') {
              return sendErr(res, 413, errText(e), { code: 'BODY_TOO_LARGE' })
            }
            return sendErr(res, 400, '读取项目交接包失败：' + errText(e))
          }
          if (buf == null || buf.length === 0) return sendErr(res, 400, '未收到有效的 ZIP 文件内容')
          try {
            const rawName = (u.searchParams.get('projectName') ?? '').trim()
            const projectName = rawName !== '' ? rawName : undefined
            const rawRoot = (u.searchParams.get('projectRoot') ?? '').trim()
            if (rawRoot !== '' && isUncPath(rawRoot)) return sendErr(res, 400, 'projectRoot 不能为网络共享路径')
            const projectRoot = rawRoot !== '' ? rawRoot : join(dataRoot, 'projects')
            const overwriteSkills = parseBoolQuery(u, 'overwriteSkills')
            const syncSkillsToHost = parseBoolQuery(u, 'syncSkillsToHost')
            const result = importProjectZip(buf, projectRoot, dataRoot, {
              projectName,
              hostSkillsRoot: deps.hostSkillsRoot,
              overwriteSkills,
              syncSkillsToHost,
            })
            if ((result.installedSkills?.length ?? 0) > 0) {
              try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
            }
            try { rememberProject(deps.stateDir, result.projectDir, result.projectName) } catch { /* ignore */ }
            return sendJson(res, 200, { ok: true, ...result })
          } catch (e) {
            return sendErr(res, 400, '导入项目交接包失败：' + errText(e))
          }
        }

        const body = await readBody(req, 120e6)
        if (body == null) return sendErr(res, 400, 'JSON 体非法或超过 120MB 上限')
        try {
          const buf = decodeBase64Zip(body.dataBase64 ?? body.data)
          const projectName = typeof body.projectName === 'string' ? body.projectName.trim() : undefined
          const scenarioResolutions = parseResolutions(body.scenarioResolutions)
          const projectRoot = (typeof body.projectRoot === 'string' && body.projectRoot.trim() !== '')
            ? body.projectRoot.trim()
            : join(dataRoot, 'projects')
          const overwriteSkills = body.overwriteSkills === true || parseBoolQuery(u, 'overwriteSkills')
          const syncSkillsToHost = body.syncSkillsToHost === true || parseBoolQuery(u, 'syncSkillsToHost')
          const result = importProjectZip(buf, projectRoot, dataRoot, {
            projectName,
            scenarioResolutions,
            hostSkillsRoot: deps.hostSkillsRoot,
            overwriteSkills,
            syncSkillsToHost,
          })
          if ((result.installedSkills?.length ?? 0) > 0) {
            try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          }
          try { rememberProject(deps.stateDir, result.projectDir, result.projectName) } catch { /* ignore */ }
          return sendJson(res, 200, { ok: true, ...result })
        } catch (e) {
          return sendErr(res, 400, '导入项目交接包失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/transfer/format/export',
      run: async (_req, res, u) => {
        try {
          const ids = parseExportIds(u)
          const { zip, manifest } = exportFormatZip(dataRoot, ids)
          const stem = manifest.items.length === 1
            ? (safeNamePart(manifest.items[0].name) || manifest.items[0].id)
            : `formats-${manifest.items.length}`
          sendZipDownload(res, zip, `${stem}.format.zip`)
        } catch (e) {
          return sendErr(res, 400, '导出样式模板包失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/transfer/format/import',
      run: async (req, res, u) => {
        const up = await readTemplateZipUpload(req, u, '样式模板包')
        if (!up.ok) return sendErr(res, up.status, up.error, up.extra)
        try {
          const result = importFormatZip(dataRoot, up.buf, { overwrite: up.overwrite })
          return sendJson(res, 200, { ok: true, ...result })
        } catch (e) {
          return sendErr(res, 400, '导入样式模板包失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/transfer/cover/export',
      run: async (_req, res, u) => {
        try {
          const ids = parseExportIds(u)
          const { zip, manifest } = exportCoverZip(dataRoot, ids)
          const stem = manifest.items.length === 1
            ? (safeNamePart(manifest.items[0].name) || manifest.items[0].id)
            : `covers-${manifest.items.length}`
          sendZipDownload(res, zip, `${stem}.cover.zip`)
        } catch (e) {
          return sendErr(res, 400, '导出封面包失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/transfer/cover/import',
      run: async (req, res, u) => {
        const up = await readTemplateZipUpload(req, u, '封面包')
        if (!up.ok) return sendErr(res, up.status, up.error, up.extra)
        try {
          const result = importCoverZip(dataRoot, up.buf, { overwrite: up.overwrite })
          return sendJson(res, 200, { ok: true, ...result })
        } catch (e) {
          return sendErr(res, 400, '导入封面包失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/transfer/deliverable/export',
      run: async (_req, res, u) => {
        try {
          const ids = parseExportIds(u)
          const { zip, manifest } = exportDeliverableZip(dataRoot, ids)
          const stem = manifest.items.length === 1
            ? (safeNamePart(manifest.items[0].name) || manifest.items[0].id)
            : `deliverables-${manifest.items.length}`
          sendZipDownload(res, zip, `${stem}.deliverable.zip`)
        } catch (e) {
          return sendErr(res, 400, '导出配套材料模板包失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/transfer/deliverable/import',
      run: async (req, res, u) => {
        const up = await readTemplateZipUpload(req, u, '配套材料模板包')
        if (!up.ok) return sendErr(res, up.status, up.error, up.extra)
        try {
          const result = importDeliverableZip(dataRoot, up.buf, { overwrite: up.overwrite })
          return sendJson(res, 200, { ok: true, ...result })
        } catch (e) {
          return sendErr(res, 400, '导入配套材料模板包失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/transfer/skill/export',
      run: async (_req, res, u) => {
        try {
          const ids = parseExportIds(u)
          const { zip, manifest } = exportSkillZip(dataRoot, ids, { hostSkillsRoot: deps.hostSkillsRoot })
          const stem = manifest.items.length === 1
            ? (safeNamePart(manifest.items[0].id) || 'skill')
            : `skills-${manifest.items.length}`
          sendZipDownload(res, zip, `${stem}.skill.zip`)
        } catch (e) {
          const status = (e as { status?: number }).status === 404 ? 404 : 400
          return sendErr(res, status, '导出技能包失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/transfer/skill/import',
      run: async (req, res, u) => {
        const up = await readTemplateZipUpload(req, u, '技能包')
        if (!up.ok) return sendErr(res, up.status, up.error, up.extra)
        try {
          const rawStrategy = up.strategy
          const strategy: SkillImportStrategy | undefined =
            rawStrategy === 'overwrite' || rawStrategy === 'skip' || rawStrategy === 'rename'
              ? rawStrategy
              : undefined
          const result = importSkillZip(dataRoot, up.buf, {
            ...(strategy != null ? { strategy } : {}),
            overwrite: up.overwrite,
          })
          if (result.imported.length > 0) {
            try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          }
          return sendJson(res, 200, { ok: true, ...result })
        } catch (e) {
          return sendErr(res, 400, '导入技能包失败：' + errText(e))
        }
      },
    },
  ]
}
