/**
 * 纯 Node/TS EMF/WMF 矢量图光栅化预览引擎（docout 层）。
 *
 * 设计目标：
 *  - 为工作台全场景（节点详情、编辑器、全局预览、导入比对、版本管理、知识库）提供 `.emf` / `.wmf` 透明高清 PNG 预览；
 *  - 完整保留原始 `.emf` / `.wmf` 矢量文件用于无损导出 Word；
 *  - 全平台优先读取 `<cacheDir>/<sha1-16>.png` 持久化缓存（0ms 命中，使鸿蒙手机/平板拉取 OneDrive 同步后的缓存 PNG 即可直接渲染）；
 *  - 进程内按 `cachePath` 单飞去重，避免并发重复启动转换；
 *  - Windows 平台通过原生 PowerShell + .NET `System.Drawing.Imaging.Metafile`（GDI+）以 2× 高清白底抗锯齿渲染为 PNG，
 *    采用 UTF-8 JSON 任务清单 + `-File <script.ps1>`，绝不把中文路径拼进命令行参数；
 *  - 非 Windows 平台无缓存或单张转换失败时绝不抛未捕获异常，优雅返回 `{ ok: false, reason }` 让调用方平滑回退原字节。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve as resolvePath } from 'node:path'
import { computePngAsymmetricCrop, parseImageInfo, type ImageCropRect } from './ooxml.js'
import type { SpawnFn, SpawnResult } from './spawn.js'

/** 跨端同步的 EMF/WMF 预览缓存目录名（cloudsync 项目与知识库同步均保留该目录） */
export const EMF_PREVIEW_DIR_NAME = '.emf-preview'

/** 预览光栅化算法版本号（升级后旧版存在裁切偏差的缓存 PNG 自动失效换代） */
export const EMF_PREVIEW_CACHE_VERSION = 'v2'

/** 全画幅像素级白边探测缓存版本号（v2：Win32 PlayEnhMetaFile 1:1 复刻 Word EMF 回放 + 覆盖 JPG/JPEG） */
export const EMF_CROP_CACHE_VERSION = 'crop-v2'

export const DEFAULT_EMF_MAX_SIDE_PX = 2200
export const DEFAULT_EMF_MIN_SIDE_PX = 400
export const DEFAULT_EMF_TIMEOUT_MS = 30_000

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

export interface RasterizeEmfOpts {
  /** 原始 .emf/.wmf 文件路径（当未提供 bytes 时从该路径读取） */
  inputPath: string
  /** 可选：已读入内存的原始矢量字节（如历史版本归档快照） */
  bytes?: Buffer
  /** 持久化 PNG 缓存目录（如 `<project>/_源/媒体/.emf-preview` 或 `<kbAssets>/.emf-preview`） */
  cacheDir: string
  /** 可选子进程执行器（路由层传 deps.spawn；单测可注入 mock） */
  spawn?: SpawnFn
  /** 平台覆写（默认 process.platform，供单测模拟非 Windows 端） */
  platform?: NodeJS.Platform
  /** 单次 PowerShell 转换超时毫秒数（默认 30000） */
  timeoutMs?: number
  /** 输出 PNG 长边上限像素（默认 2200） */
  maxSidePx?: number
  /** 输出 PNG 长边下限像素（默认 400） */
  minSidePx?: number
  /** 可选日志回调 */
  log?: (msg: string) => void
}

export type RasterizeEmfResult =
  | { ok: true; png: Buffer; cached: boolean; cachePath: string; sha1: string }
  | { ok: false; reason: string }

export interface PreRasterizeEmfItem {
  inputPath: string
  cacheDir: string
  bytes?: Buffer
}

export interface PreRasterizeEmfOpts {
  spawn?: SpawnFn
  platform?: NodeJS.Platform
  timeoutMs?: number
  maxSidePx?: number
  minSidePx?: number
  log?: (msg: string) => void
}

export interface DetectEmfCropItem {
  key: string
  absPath: string
  bytes: Buffer
}

export interface DetectEmfCropOpts {
  spawn?: SpawnFn
  platform?: NodeJS.Platform
  timeoutMs?: number
  maxSidePx?: number
  log?: (msg: string) => void
}

interface PsJobSpec {
  sha1: string
  inputPath: string
  outputPath: string
  tempPath: string
  fallbackW: number
  fallbackH: number
  maxSidePx: number
  minSidePx: number
}

type SpawnOutcome =
  | { timedOut: true }
  | { timedOut: false; result: SpawnResult }
  | { timedOut: false; threw: unknown }

const inFlight = new Map<string, Promise<RasterizeEmfResult>>()

/** 判断路径或扩展名是否为 `.emf` / `.wmf`（忽略大小写与 URL 查询串/锚点） */
export function isEmfOrWmfExt(pathOrExt: string): boolean {
  const clean = String(pathOrExt ?? '').trim().replace(/[?#].*$/, '')
  if (clean === '') return false
  const low = clean.toLowerCase()
  if (low === 'emf' || low === 'wmf' || low === '.emf' || low === '.wmf') return true
  return /\.(?:emf|wmf)$/i.test(clean)
}

/** 判断路径或扩展名是否支持全画幅像素级白边探测（`.emf` / `.wmf` / `.jpg` / `.jpeg`） */
export function isCropProbeImageExt(pathOrExt: string): boolean {
  const clean = String(pathOrExt ?? '').trim().replace(/[?#].*$/, '')
  if (clean === '') return false
  const low = clean.toLowerCase()
  if (
    low === 'emf' || low === 'wmf' || low === 'jpg' || low === 'jpeg' ||
    low === '.emf' || low === '.wmf' || low === '.jpg' || low === '.jpeg'
  ) {
    return true
  }
  return /\.(?:emf|wmf|jpe?g)$/i.test(clean)
}

/** 按原始字节 SHA-1 前 16 位生成带版本标识的稳定缓存文件名 `v2-<sha1>.png` */
export function emfPreviewCachePath(cacheDir: string, rawBytes: Buffer | Uint8Array): { sha1: string; path: string } {
  const sha1 = createHash('sha1').update(rawBytes).digest('hex').slice(0, 16)
  return { sha1, path: join(cacheDir, `${EMF_PREVIEW_CACHE_VERSION}-${sha1}.png`) }
}

/** 按原始字节 SHA-1 前 16 位生成全画幅白边探测结果缓存路径 `crop-v2-<sha1>.json` */
export function emfCropCachePath(cacheDir: string, rawBytes: Buffer | Uint8Array): { sha1: string; path: string } {
  const sha1 = createHash('sha1').update(rawBytes).digest('hex').slice(0, 16)
  return { sha1, path: join(cacheDir, `${EMF_CROP_CACHE_VERSION}-${sha1}.json`) }
}

/** 根据源边界宽高、DPI 与长边上下限计算 2× 光栅化目标画布像素尺寸 */
export function computeEmfRasterTargetSize(
  srcW: number,
  srcH: number,
  opts?: { dpiX?: number; dpiY?: number; minSidePx?: number; maxSidePx?: number },
): { widthPx: number; heightPx: number } {
  let w = Number.isFinite(srcW) && srcW > 0 ? srcW : 800
  let h = Number.isFinite(srcH) && srcH > 0 ? srcH : 600
  const dpiX = opts?.dpiX ?? 0
  const dpiY = opts?.dpiY ?? 0
  if (dpiX > 0 && dpiY > 0 && Math.abs(dpiX - dpiY) > 1.0) {
    w = w * (96.0 / dpiX)
    h = h * (96.0 / dpiY)
  }
  const maxSide = clampPx(opts?.maxSidePx, DEFAULT_EMF_MAX_SIDE_PX, 200, 4096)
  const minSide = clampPx(opts?.minSidePx, DEFAULT_EMF_MIN_SIDE_PX, 64, maxSide)
  let targetW = w * 2.0
  let targetH = h * 2.0
  const longSide = Math.max(targetW, targetH)
  if (longSide > maxSide) {
    const scale = maxSide / longSide
    targetW *= scale
    targetH *= scale
  } else if (longSide < minSide) {
    const scale = minSide / longSide
    targetW *= scale
    targetH *= scale
  }
  return {
    widthPx: Math.max(1, Math.round(targetW)),
    heightPx: Math.max(1, Math.round(targetH)),
  }
}

function isValidPngBuffer(buf: Buffer): boolean {
  if (buf.length < PNG_SIG.length) return false
  for (let i = 0; i < PNG_SIG.length; i += 1) {
    if (buf[i] !== PNG_SIG[i]) return false
  }
  return true
}

function tryReadCachedPng(cachePath: string): Buffer | null {
  try {
    if (!existsSync(cachePath)) return null
    const buf = readFileSync(cachePath)
    return isValidPngBuffer(buf) ? buf : null
  } catch {
    return null
  }
}

function cacheKeyOf(cachePath: string): string {
  const abs = resolvePath(cachePath)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

function clampPx(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(min, Math.min(max, Math.round(raw)))
}

function normalizeExt(inputPath: string): '.emf' | '.wmf' {
  const e = extname(inputPath).toLowerCase()
  return e === '.wmf' ? '.wmf' : '.emf'
}

type ProbeImageExt = '.emf' | '.wmf' | '.jpg' | '.jpeg'

function normalizeProbeExt(absPath: string, key: string): ProbeImageExt {
  for (const raw of [absPath, key]) {
    const clean = String(raw ?? '').trim().replace(/[?#].*$/, '')
    const e = extname(clean).toLowerCase()
    if (e === '.emf' || e === '.wmf' || e === '.jpg' || e === '.jpeg') return e
  }
  return '.emf'
}

/** 兜底默认 spawn（仅在调用方未注入 spawn 时懒加载 node:child_process，支持超时强杀） */
async function defaultSpawnWithTimeout(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<SpawnOutcome> {
  const { spawn } = await import('node:child_process')
  return await new Promise((resolveDone) => {
    let settled = false
    let child: ReturnType<typeof spawn> | null = null
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child?.kill() } catch { /* ignore */ }
      resolveDone({ timedOut: true })
    }, timeoutMs)

    try {
      child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      clearTimeout(timer)
      settled = true
      resolveDone({ timedOut: false, threw: e })
      return
    }
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout?.on('data', (c: Buffer) => out.push(c))
    child.stderr?.on('data', (c: Buffer) => err.push(c))
    child.on('error', (e) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveDone({ timedOut: false, threw: e })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveDone({
        timedOut: false,
        result: {
          code: code ?? 1,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
        },
      })
    })
  })
}

async function spawnWithTimeout(
  spawnFn: SpawnFn | undefined,
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<SpawnOutcome> {
  if (spawnFn == null) {
    return await defaultSpawnWithTimeout(command, args, cwd, timeoutMs)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<SpawnOutcome>((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout({ timedOut: true }), timeoutMs)
  })
  const runPromise: Promise<SpawnOutcome> = Promise.resolve()
    .then(() => spawnFn(command, args, cwd))
    .then(
      (result) => ({ timedOut: false as const, result }),
      (threw: unknown) => ({ timedOut: false as const, threw }),
    )
  try {
    return await Promise.race([timeoutPromise, runPromise])
  } finally {
    if (timer != null) clearTimeout(timer)
  }
}

/** 构造 Windows 原生 GDI+ 批量光栅化 PowerShell 脚本（UTF-8 清单驱动，严格 Dispose） */
function buildPsRasterScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Drawing',
    "$manifestPath = Join-Path $PSScriptRoot 'jobs.json'",
    '$rawJson = [System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8)',
    '$parsed = $rawJson | ConvertFrom-Json',
    '$jobs = if ($parsed -ne $null -and $parsed.jobs -ne $null) { @($parsed.jobs) } else { @() }',
    'foreach ($job in $jobs) {',
    '  if ($job -eq $null) { continue }',
    '  $ms = $null',
    '  $meta = $null',
    '  $bmp = $null',
    '  $g = $null',
    '  $tmpPath = [string]$job.tempPath',
    '  try {',
    '    $inPath = [string]$job.inputPath',
    '    $outPath = [string]$job.outputPath',
    '    if ([string]::IsNullOrEmpty($inPath) -or -not [System.IO.File]::Exists($inPath)) { continue }',
    '    $bytes = [System.IO.File]::ReadAllBytes($inPath)',
    '    if ($bytes -eq $null -or $bytes.Length -eq 0) { continue }',
    '    $ms = New-Object System.IO.MemoryStream (,$bytes)',
    '    $meta = New-Object System.Drawing.Imaging.Metafile($ms)',
    '    $srcW = 0.0',
    '    $srcH = 0.0',
    '    $hasBounds = $false',
    '    $unit = [System.Drawing.GraphicsUnit]::Pixel',
    '    $bounds = $null',
    '    $hdr = $null',
    '    try { $hdr = $meta.GetMetafileHeader() } catch {}',
    '    try {',
    '      $bounds = $meta.GetBounds([ref]$unit)',
    '      if ($bounds -ne $null -and $bounds.Width -gt 0 -and $bounds.Height -gt 0) {',
    '        $hasBounds = $true',
    '        $srcW = [double]$bounds.Width',
    '        $srcH = [double]$bounds.Height',
    '        if ($hdr -ne $null -and $hdr.DpiX -gt 0 -and $hdr.DpiY -gt 0 -and [Math]::Abs($hdr.DpiX - $hdr.DpiY) -gt 1.0) {',
    '          $srcW = $srcW * (96.0 / [double]$hdr.DpiX)',
    '          $srcH = $srcH * (96.0 / [double]$hdr.DpiY)',
    '        }',
    '      }',
    '    } catch {}',
    '    if (-not $hasBounds) {',
    '      try {',
    '        if ($hdr -ne $null -and $hdr.Bounds.Width -gt 0 -and $hdr.Bounds.Height -gt 0) {',
    '          $srcW = [double]$hdr.Bounds.Width',
    '          $srcH = [double]$hdr.Bounds.Height',
    '          if ($hdr.DpiX -gt 0 -and $hdr.DpiY -gt 0 -and [Math]::Abs($hdr.DpiX - $hdr.DpiY) -gt 1.0) {',
    '            $srcW = $srcW * (96.0 / [double]$hdr.DpiX)',
    '            $srcH = $srcH * (96.0 / [double]$hdr.DpiY)',
    '          }',
    '        }',
    '      } catch {}',
    '    }',
    '    if ($srcW -le 0 -or $srcH -le 0) {',
    '      if ($meta.Width -gt 0 -and $meta.Height -gt 0) {',
    '        $srcW = [double]$meta.Width',
    '        $srcH = [double]$meta.Height',
    '      }',
    '    }',
    '    if ($srcW -le 0 -or $srcH -le 0) {',
    '      $srcW = [double]$job.fallbackW',
    '      $srcH = [double]$job.fallbackH',
    '    }',
    '    if ($srcW -le 0 -or $srcH -le 0) {',
    '      $srcW = 800.0',
    '      $srcH = 600.0',
    '    }',
    '    $maxSide = [double]$job.maxSidePx',
    '    $minSide = [double]$job.minSidePx',
    '    $targetW = $srcW * 2.0',
    '    $targetH = $srcH * 2.0',
    '    $longSide = [Math]::Max($targetW, $targetH)',
    '    if ($longSide -gt $maxSide) {',
    '      $scale = $maxSide / $longSide',
    '      $targetW = $targetW * $scale',
    '      $targetH = $targetH * $scale',
    '    } elseif ($longSide -lt $minSide) {',
    '      $scale = $minSide / $longSide',
    '      $targetW = $targetW * $scale',
    '      $targetH = $targetH * $scale',
    '    }',
    '    $outW = [Math]::Max(1, [int][Math]::Round($targetW))',
    '    $outH = [Math]::Max(1, [int][Math]::Round($targetH))',
    '    $bmp = New-Object System.Drawing.Bitmap($outW, $outH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)',
    '    $g = [System.Drawing.Graphics]::FromImage($bmp)',
    '    $g.Clear([System.Drawing.Color]::White)',
    '    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias',
    '    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality',
    '    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality',
    '    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit',
    '    $destRect = New-Object System.Drawing.Rectangle(0, 0, $outW, $outH)',
    '    if ($hasBounds) {',
    '      $g.DrawImage($meta, $destRect, [float]$bounds.X, [float]$bounds.Y, [float]$bounds.Width, [float]$bounds.Height, $unit)',
    '    } else {',
    '      $g.DrawImage($meta, $destRect)',
    '    }',
    '    $outDir = [System.IO.Path]::GetDirectoryName($outPath)',
    '    if (-not [string]::IsNullOrEmpty($outDir) -and -not [System.IO.Directory]::Exists($outDir)) {',
    '      [void][System.IO.Directory]::CreateDirectory($outDir)',
    '    }',
    '    $bmp.Save($tmpPath, [System.Drawing.Imaging.ImageFormat]::Png)',
    '    $g.Dispose(); $g = $null',
    '    $bmp.Dispose(); $bmp = $null',
    '    $meta.Dispose(); $meta = $null',
    '    $ms.Dispose(); $ms = $null',
    '    if ([System.IO.File]::Exists($tmpPath)) {',
    '      try {',
    '        if ([System.IO.File]::Exists($outPath)) {',
    '          [System.IO.File]::Copy($tmpPath, $outPath, $true)',
    '          [System.IO.File]::Delete($tmpPath)',
    '        } else {',
    '          [System.IO.File]::Move($tmpPath, $outPath)',
    '        }',
    '      } catch {',
    '        if ([System.IO.File]::Exists($tmpPath)) {',
    '          try { [System.IO.File]::Delete($tmpPath) } catch {}',
    '        }',
    '      }',
    '    }',
    '  } catch {',
    '    $msg = $_.Exception.Message',
    '    [Console]::Error.WriteLine("EMF_ERR:$($job.sha1):$msg")',
    '    if (-not [string]::IsNullOrEmpty($tmpPath) -and [System.IO.File]::Exists($tmpPath)) {',
    '      try { [System.IO.File]::Delete($tmpPath) } catch {}',
    '    }',
    '  } finally {',
    '    if ($g -ne $null) { try { $g.Dispose() } catch {} }',
    '    if ($bmp -ne $null) { try { $bmp.Dispose() } catch {} }',
    '    if ($meta -ne $null) { try { $meta.Dispose() } catch {} }',
    '    if ($ms -ne $null) { try { $ms.Dispose() } catch {} }',
    '  }',
    '}',
  ].join('\r\n') + '\r\n'
}

interface BatchRunItem {
  sha1: string
  rawBytes: Buffer
  ext: '.emf' | '.wmf'
  cacheDir: string
  cachePath: string
  fallbackW: number
  fallbackH: number
}

async function runWindowsGdiBatch(
  items: readonly BatchRunItem[],
  opts: {
    spawn?: SpawnFn
    timeoutMs: number
    maxSidePx: number
    minSidePx: number
    log?: (msg: string) => void
  },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (items.length === 0) return { ok: true }
  let workDir = ''
  try {
    workDir = mkdtempSync(join(tmpdir(), 'dsh-emf-'))
    const rand = randomBytes(4).toString('hex')
    const jobs: PsJobSpec[] = []
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i]
      mkdirSync(it.cacheDir, { recursive: true })
      // 将确切字节写入临时输入文件：避免历史快照与磁盘文件偏差，也彻底杜绝原文件被短暂占用
      const tmpIn = join(workDir, `in-${String(i)}${it.ext}`)
      writeFileSync(tmpIn, it.rawBytes)
      const tmpOut = join(it.cacheDir, `${it.sha1}.tmp.${String(process.pid)}.${rand}.png`)
      jobs.push({
        sha1: it.sha1,
        inputPath: tmpIn,
        outputPath: it.cachePath,
        tempPath: tmpOut,
        fallbackW: it.fallbackW,
        fallbackH: it.fallbackH,
        maxSidePx: opts.maxSidePx,
        minSidePx: opts.minSidePx,
      })
    }
    const manifestPath = join(workDir, 'jobs.json')
    const scriptPath = join(workDir, 'render.ps1')
    writeFileSync(manifestPath, JSON.stringify({ jobs }, null, 2), 'utf8')
    // UTF-8 BOM 确保 Windows PowerShell 5.1 稳定按 UTF-8 解析脚本
    writeFileSync(scriptPath, '\uFEFF' + buildPsRasterScript(), 'utf8')

    const outcome = await spawnWithTimeout(
      opts.spawn,
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      workDir,
      opts.timeoutMs,
    )
    if (outcome.timedOut) {
      const reason = `EMF/WMF 光栅化超时（${String(Math.round(opts.timeoutMs / 1000))}s）`
      opts.log?.('emfraster: ' + reason)
      return { ok: false, reason }
    }
    if ('threw' in outcome) {
      const msg = outcome.threw instanceof Error ? outcome.threw.message : String(outcome.threw)
      const reason = '启动 PowerShell 光栅化失败：' + msg
      opts.log?.('emfraster: ' + reason)
      return { ok: false, reason }
    }
    if (outcome.result.code !== 0) {
      const detail = (outcome.result.stderr || outcome.result.stdout).trim().slice(0, 240)
      const reason = `PowerShell 光栅化退出码 ${String(outcome.result.code)}${detail !== '' ? '：' + detail : ''}`
      opts.log?.('emfraster: ' + reason)
      return { ok: false, reason }
    }
    if (outcome.result.stderr.trim() !== '') {
      opts.log?.('emfraster stderr: ' + outcome.result.stderr.trim().slice(0, 240))
    }
    return { ok: true }
  } catch (e) {
    const reason = 'EMF/WMF 光栅化异常：' + (e instanceof Error ? e.message : String(e))
    opts.log?.('emfraster: ' + reason)
    return { ok: false, reason }
  } finally {
    if (workDir !== '') {
      try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
}

/**
 * 将单张 `.emf` / `.wmf` 光栅化为 2× 高清白底 PNG 并落盘缓存。
 * 全平台优先命中 `<cacheDir>/<sha1-16>.png`；同图并发自动单飞去重；失败永不抛未捕获异常。
 */
export async function rasterizeEmfToPng(opts: RasterizeEmfOpts): Promise<RasterizeEmfResult> {
  try {
    let rawBytes: Buffer
    if (opts.bytes != null) {
      rawBytes = opts.bytes
    } else {
      if (opts.inputPath === '' || !existsSync(opts.inputPath)) {
        return { ok: false, reason: '源文件不存在：' + opts.inputPath }
      }
      rawBytes = readFileSync(opts.inputPath)
    }
    if (rawBytes.length === 0) {
      return { ok: false, reason: 'EMF/WMF 文件为空' }
    }

    const { sha1, path: cachePath } = emfPreviewCachePath(opts.cacheDir, rawBytes)
    const cachedPng = tryReadCachedPng(cachePath)
    if (cachedPng != null) {
      return { ok: true, png: cachedPng, cached: true, cachePath, sha1 }
    }

    const platform = opts.platform ?? process.platform
    if (platform !== 'win32') {
      return { ok: false, reason: `当前平台（${platform}）无原生 GDI+ 光栅化能力且未命中预转换缓存` }
    }

    const key = cacheKeyOf(cachePath)
    const existing = inFlight.get(key)
    if (existing != null) {
      return await existing
    }

    const info = parseImageInfo(new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength))
    const fallbackW = info != null && info.widthPx > 0 ? info.widthPx : 800
    const fallbackH = info != null && info.heightPx > 0 ? info.heightPx : 600
    const maxSidePx = clampPx(opts.maxSidePx, DEFAULT_EMF_MAX_SIDE_PX, 400, 8192)
    const minSidePx = clampPx(opts.minSidePx, DEFAULT_EMF_MIN_SIDE_PX, 64, maxSidePx)
    const timeoutMs = Math.max(2000, Math.floor(opts.timeoutMs ?? DEFAULT_EMF_TIMEOUT_MS))

    const task: Promise<RasterizeEmfResult> = (async (): Promise<RasterizeEmfResult> => {
      // 双检缓存（等待事件循环期间可能已由其他批量任务落盘）
      const hitAgain = tryReadCachedPng(cachePath)
      if (hitAgain != null) {
        return { ok: true, png: hitAgain, cached: true, cachePath, sha1 }
      }
      const run = await runWindowsGdiBatch(
        [{
          sha1,
          rawBytes,
          ext: normalizeExt(opts.inputPath),
          cacheDir: opts.cacheDir,
          cachePath,
          fallbackW,
          fallbackH,
        }],
        { spawn: opts.spawn, timeoutMs, maxSidePx, minSidePx, log: opts.log },
      )
      const produced = tryReadCachedPng(cachePath)
      if (produced != null) {
        return { ok: true, png: produced, cached: false, cachePath, sha1 }
      }
      return {
        ok: false,
        reason: run.ok ? 'GDI+ 未产出有效 PNG 文件（可能源文件损坏或格式不支持）' : run.reason,
      }
    })().finally(() => {
      if (inFlight.get(key) === task) inFlight.delete(key)
    })

    inFlight.set(key, task)
    return await task
  } catch (e) {
    const reason = 'EMF/WMF 光栅化失败：' + (e instanceof Error ? e.message : String(e))
    opts.log?.('emfraster: ' + reason)
    return { ok: false, reason }
  }
}

/**
 * 批量预光栅化 `.emf` / `.wmf` 文件（单次 PowerShell 进程处理全部未命中缓存的文件，避免多张图重复冷启动）。
 * 返回当前已拥有有效 PNG 预览缓存的文件数（静默容错，绝不抛异常）。
 */
export async function preRasterizeEmfFiles(
  items: Array<PreRasterizeEmfItem>,
  opts: PreRasterizeEmfOpts = {},
): Promise<number> {
  try {
    if (!Array.isArray(items) || items.length === 0) return 0
    const platform = opts.platform ?? process.platform
    const maxSidePx = clampPx(opts.maxSidePx, DEFAULT_EMF_MAX_SIDE_PX, 400, 8192)
    const minSidePx = clampPx(opts.minSidePx, DEFAULT_EMF_MIN_SIDE_PX, 64, maxSidePx)

    let ready = 0
    const pendingByKey = new Map<string, BatchRunItem>()
    const pendingList: BatchRunItem[] = []

    for (const item of items) {
      if (item == null || !isEmfOrWmfExt(item.inputPath)) continue
      let rawBytes: Buffer
      try {
        if (item.bytes != null) {
          rawBytes = item.bytes
        } else {
          if (!existsSync(item.inputPath)) continue
          rawBytes = readFileSync(item.inputPath)
        }
      } catch {
        continue
      }
      if (rawBytes.length === 0) continue
      const { sha1, path: cachePath } = emfPreviewCachePath(item.cacheDir, rawBytes)
      if (tryReadCachedPng(cachePath) != null) {
        ready += 1
        continue
      }
      const key = cacheKeyOf(cachePath)
      if (pendingByKey.has(key)) continue
      const info = parseImageInfo(new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength))
      const entry: BatchRunItem = {
        sha1,
        rawBytes,
        ext: normalizeExt(item.inputPath),
        cacheDir: item.cacheDir,
        cachePath,
        fallbackW: info != null && info.widthPx > 0 ? info.widthPx : 800,
        fallbackH: info != null && info.heightPx > 0 ? info.heightPx : 600,
      }
      pendingByKey.set(key, entry)
      pendingList.push(entry)
    }

    if (pendingList.length === 0 || platform !== 'win32') {
      return ready
    }

    const timeoutMs = Math.max(
      DEFAULT_EMF_TIMEOUT_MS,
      Math.floor(opts.timeoutMs ?? (DEFAULT_EMF_TIMEOUT_MS + pendingList.length * 4000)),
    )
    await runWindowsGdiBatch(pendingList, {
      spawn: opts.spawn,
      timeoutMs,
      maxSidePx,
      minSidePx,
      log: opts.log,
    })

    for (const it of pendingList) {
      if (tryReadCachedPng(it.cachePath) != null) ready += 1
    }
    return ready
  } catch (e) {
    opts.log?.('emfraster batch error: ' + (e instanceof Error ? e.message : String(e)))
    return 0
  }
}

function sanitizeCachedCropRect(raw: unknown): ImageCropRect | null {
  if (raw == null || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const l = typeof o.l === 'number' && Number.isFinite(o.l) && o.l >= 0 ? Math.round(o.l) : -1
  const t = typeof o.t === 'number' && Number.isFinite(o.t) && o.t >= 0 ? Math.round(o.t) : -1
  const r = typeof o.r === 'number' && Number.isFinite(o.r) && o.r >= 0 ? Math.round(o.r) : -1
  const b = typeof o.b === 'number' && Number.isFinite(o.b) && o.b >= 0 ? Math.round(o.b) : -1
  if (l < 0 || t < 0 || r < 0 || b < 0) return null
  if (l + r >= 95_000 || t + b >= 95_000) return null
  if (l === 0 && t === 0 && r === 0 && b === 0) return null
  return { l, t, r, b }
}

function tryReadCropCache(cachePath: string): { hit: true; crop: ImageCropRect | null } | { hit: false } {
  try {
    if (!existsSync(cachePath)) return { hit: false }
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8')) as { crop?: unknown }
    if (parsed == null || typeof parsed !== 'object' || !Object.prototype.hasOwnProperty.call(parsed, 'crop')) {
      return { hit: false }
    }
    if (parsed.crop === null) return { hit: true, crop: null }
    const crop = sanitizeCachedCropRect(parsed.crop)
    return crop != null ? { hit: true, crop } : { hit: false }
  } catch {
    return { hit: false }
  }
}

/** 构造全画幅白底位图探测 PowerShell 脚本：EMF 走 Win32 PlayEnhMetaFile 1:1 复刻 Word rclFrame 回放，JPG/JPEG 走 System.Drawing.Image 缩放，WMF 走 GDI+ */
function buildPsFrameProbeScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Drawing',
    "if (-not ([System.Management.Automation.PSTypeName]'DshWin32EmfProbe').Type) {",
    '  Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class DshWin32EmfProbe {',
    '  [StructLayout(LayoutKind.Sequential)]',
    '  public struct RECT {',
    '    public int Left;',
    '    public int Top;',
    '    public int Right;',
    '    public int Bottom;',
    '    public RECT(int l, int t, int r, int b) { Left = l; Top = t; Right = r; Bottom = b; }',
    '  }',
    '  [DllImport("gdi32.dll", SetLastError = true)]',
    '  public static extern IntPtr SetEnhMetaFileBits(uint cbBuffer, byte[] lpData);',
    '  [DllImport("gdi32.dll", SetLastError = true)]',
    '  [return: MarshalAs(UnmanagedType.Bool)]',
    '  public static extern bool PlayEnhMetaFile(IntPtr hdc, IntPtr hemf, ref RECT lprect);',
    '  [DllImport("gdi32.dll", SetLastError = true)]',
    '  [return: MarshalAs(UnmanagedType.Bool)]',
    '  public static extern bool DeleteEnhMetaFile(IntPtr hemf);',
    '}',
    '"@',
    '}',
    "$manifestPath = Join-Path $PSScriptRoot 'probe-jobs.json'",
    '$rawJson = [System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8)',
    '$parsed = $rawJson | ConvertFrom-Json',
    '$jobs = if ($parsed -ne $null -and $parsed.jobs -ne $null) { @($parsed.jobs) } else { @() }',
    'foreach ($job in $jobs) {',
    '  if ($job -eq $null) { continue }',
    '  $ms = $null',
    '  $meta = $null',
    '  $img = $null',
    '  $bmp = $null',
    '  $g = $null',
    '  try {',
    '    $inPath = [string]$job.inputPath',
    '    $outPath = [string]$job.outputPath',
    '    if ([string]::IsNullOrEmpty($inPath) -or -not [System.IO.File]::Exists($inPath)) { continue }',
    '    $bytes = [System.IO.File]::ReadAllBytes($inPath)',
    '    if ($bytes -eq $null -or $bytes.Length -eq 0) { continue }',
    '    $ext = ([string]$job.ext).ToLowerInvariant()',
    '    if ([string]::IsNullOrEmpty($ext)) { $ext = [System.IO.Path]::GetExtension($inPath).ToLowerInvariant() }',
    '    $maxSide = [double]$job.maxSidePx',
    '    $minSide = [double]$job.minSidePx',
    "    if ($ext -eq '.jpg' -or $ext -eq '.jpeg') {",
    '      $ms = New-Object System.IO.MemoryStream (,$bytes)',
    '      $img = [System.Drawing.Image]::FromStream($ms)',
    '      $srcW = [double]$img.Width',
    '      $srcH = [double]$img.Height',
    '      if ($srcW -le 0 -or $srcH -le 0) { $srcW = [double]$job.fallbackW; $srcH = [double]$job.fallbackH }',
    '      if ($srcW -le 0 -or $srcH -le 0) { $srcW = 800.0; $srcH = 600.0 }',
    '      $longSide = [Math]::Max($srcW, $srcH)',
    '      $scale = if ($longSide -gt $maxSide) { $maxSide / $longSide } else { 1.0 }',
    '      $outW = [Math]::Max(32, [int][Math]::Round($srcW * $scale))',
    '      $outH = [Math]::Max(32, [int][Math]::Round($srcH * $scale))',
    '      $bmp = New-Object System.Drawing.Bitmap($outW, $outH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)',
    '      $g = [System.Drawing.Graphics]::FromImage($bmp)',
    '      $g.Clear([System.Drawing.Color]::White)',
    '      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '      $g.DrawImage($img, 0, 0, $outW, $outH)',
    '      $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)',
    "    } elseif ($ext -eq '.emf') {",
    '      $srcW = [double]$job.fallbackW',
    '      $srcH = [double]$job.fallbackH',
    '      if ($srcW -le 0 -or $srcH -le 0) { $srcW = 800.0; $srcH = 600.0 }',
    '      $longSide = [Math]::Max($srcW, $srcH)',
    '      $scale = 1.0',
    '      if ($longSide -gt $maxSide) { $scale = $maxSide / $longSide }',
    '      elseif ($longSide -lt $minSide) { $scale = $minSide / $longSide }',
    '      $outW = [Math]::Max(32, [int][Math]::Round($srcW * $scale))',
    '      $outH = [Math]::Max(32, [int][Math]::Round($srcH * $scale))',
    '      $bmp = New-Object System.Drawing.Bitmap($outW, $outH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)',
    '      $g = [System.Drawing.Graphics]::FromImage($bmp)',
    '      $g.Clear([System.Drawing.Color]::White)',
    '      $played = $false',
    '      $hemf = [IntPtr]::Zero',
    '      $hdc = [IntPtr]::Zero',
    '      try {',
    '        $hemf = [DshWin32EmfProbe]::SetEnhMetaFileBits([uint32]$bytes.Length, $bytes)',
    '        if ($hemf -ne [IntPtr]::Zero) {',
    '          $rect = New-Object DshWin32EmfProbe+RECT(0, 0, $outW, $outH)',
    '          $hdc = $g.GetHdc()',
    '          $played = [DshWin32EmfProbe]::PlayEnhMetaFile($hdc, $hemf, [ref]$rect)',
    '        }',
    '      } catch {',
    '        $played = $false',
    '      } finally {',
    '        if ($hdc -ne [IntPtr]::Zero) { try { $g.ReleaseHdc($hdc) } catch {}; $hdc = [IntPtr]::Zero }',
    '        if ($hemf -ne [IntPtr]::Zero) { try { [void][DshWin32EmfProbe]::DeleteEnhMetaFile($hemf) } catch {}; $hemf = [IntPtr]::Zero }',
    '      }',
    '      if (-not $played) {',
    '        $g.Clear([System.Drawing.Color]::White)',
    '        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias',
    '        $ms = New-Object System.IO.MemoryStream (,$bytes)',
    '        $meta = New-Object System.Drawing.Imaging.Metafile($ms)',
    '        $g.DrawImage($meta, 0, 0, $outW, $outH)',
    '      }',
    '      $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)',
    '    } else {',
    '      $ms = New-Object System.IO.MemoryStream (,$bytes)',
    '      $meta = New-Object System.Drawing.Imaging.Metafile($ms)',
    '      $srcW = [double]$job.fallbackW',
    '      $srcH = [double]$job.fallbackH',
    '      if ($srcW -le 0 -or $srcH -le 0) {',
    '        if ($meta.Width -gt 0 -and $meta.Height -gt 0) {',
    '          $srcW = [double]$meta.Width',
    '          $srcH = [double]$meta.Height',
    '        } else {',
    '          $srcW = 800.0',
    '          $srcH = 600.0',
    '        }',
    '      }',
    '      $longSide = [Math]::Max($srcW, $srcH)',
    '      $scale = 1.0',
    '      if ($longSide -gt $maxSide) { $scale = $maxSide / $longSide }',
    '      elseif ($longSide -lt $minSide) { $scale = $minSide / $longSide }',
    '      $outW = [Math]::Max(32, [int][Math]::Round($srcW * $scale))',
    '      $outH = [Math]::Max(32, [int][Math]::Round($srcH * $scale))',
    '      $bmp = New-Object System.Drawing.Bitmap($outW, $outH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)',
    '      $g = [System.Drawing.Graphics]::FromImage($bmp)',
    '      $g.Clear([System.Drawing.Color]::White)',
    '      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias',
    '      $g.DrawImage($meta, 0, 0, $outW, $outH)',
    '      $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)',
    '    }',
    '  } catch {',
    '    [Console]::Error.WriteLine("EMF_PROBE_ERR:$($job.sha1):$($_.Exception.Message)")',
    '  } finally {',
    '    if ($g -ne $null) { try { $g.Dispose() } catch {} }',
    '    if ($bmp -ne $null) { try { $bmp.Dispose() } catch {} }',
    '    if ($img -ne $null) { try { $img.Dispose() } catch {} }',
    '    if ($meta -ne $null) { try { $meta.Dispose() } catch {} }',
    '    if ($ms -ne $null) { try { $ms.Dispose() } catch {} }',
    '  }',
    '}',
  ].join('\r\n') + '\r\n'
}

/**
 * 批量全画幅像素探测 `.emf` / `.wmf` / `.jpg` / `.jpeg` 显著单侧水平白边，返回 `Map<key, ImageCropRect>`。
 * - 按 `sha1` 读写 `<cacheDir>/crop-v2-<sha1>.json` 持久化缓存（二次合稿 0ms 命中）；
 * - Windows 下单次 PowerShell 批处理生成紧凑白底探测位图（EMF 优先走 Win32 `PlayEnhMetaFile` 对齐 Word `rclFrame`），并在 Node 侧调用 `computePngAsymmetricCrop`；
 * - 非 Windows 或子进程不可用时平滑返回已有缓存命中集合，绝不抛异常阻塞合稿。
 */
export async function detectEmfFrameAsymmetricCrops(
  items: ReadonlyArray<DetectEmfCropItem>,
  cacheDir: string,
  opts: DetectEmfCropOpts = {},
): Promise<Map<string, ImageCropRect>> {
  const result = new Map<string, ImageCropRect>()
  try {
    if (!Array.isArray(items) || items.length === 0) return result
    const platform = opts.platform ?? process.platform
    const maxSidePx = clampPx(opts.maxSidePx, 960, 240, 1600)
    const minSidePx = Math.min(240, maxSidePx)

    interface PendingProbe {
      sha1: string
      ext: ProbeImageExt
      bytes: Buffer
      cachePath: string
      fallbackW: number
      fallbackH: number
      keys: string[]
    }
    const pendingBySha = new Map<string, PendingProbe>()

    for (const item of items) {
      if (item == null || item.bytes == null || item.bytes.length === 0) continue
      if (!isCropProbeImageExt(item.absPath) && !isCropProbeImageExt(item.key)) continue
      const { sha1, path: cachePath } = emfCropCachePath(cacheDir, item.bytes)
      const cached = tryReadCropCache(cachePath)
      if (cached.hit) {
        if (cached.crop != null) result.set(item.key, cached.crop)
        continue
      }
      const exist = pendingBySha.get(sha1)
      if (exist != null) {
        if (!exist.keys.includes(item.key)) exist.keys.push(item.key)
        continue
      }
      const info = parseImageInfo(new Uint8Array(item.bytes.buffer, item.bytes.byteOffset, item.bytes.byteLength))
      pendingBySha.set(sha1, {
        sha1,
        ext: normalizeProbeExt(item.absPath, item.key),
        bytes: item.bytes,
        cachePath,
        fallbackW: info != null ? (info.rawWidthPx ?? info.widthPx) : 800,
        fallbackH: info != null ? (info.rawHeightPx ?? info.heightPx) : 600,
        keys: [item.key],
      })
    }

    const pending = [...pendingBySha.values()]
    if (pending.length === 0 || platform !== 'win32') return result

    let workDir = ''
    try {
      workDir = mkdtempSync(join(tmpdir(), 'dsh-emf-crop-'))
      mkdirSync(cacheDir, { recursive: true })
      const probeJobs: Array<{
        sha1: string
        ext: ProbeImageExt
        inputPath: string
        outputPath: string
        fallbackW: number
        fallbackH: number
        maxSidePx: number
        minSidePx: number
      }> = []
      const probePngPaths: string[] = []
      for (let i = 0; i < pending.length; i += 1) {
        const p = pending[i]
        const tmpIn = join(workDir, `in-${String(i)}${p.ext}`)
        const tmpPng = join(workDir, `probe-${String(i)}.png`)
        writeFileSync(tmpIn, p.bytes)
        probePngPaths.push(tmpPng)
        probeJobs.push({
          sha1: p.sha1,
          ext: p.ext,
          inputPath: tmpIn,
          outputPath: tmpPng,
          fallbackW: p.fallbackW,
          fallbackH: p.fallbackH,
          maxSidePx,
          minSidePx,
        })
      }
      const manifestPath = join(workDir, 'probe-jobs.json')
      const scriptPath = join(workDir, 'probe.ps1')
      writeFileSync(manifestPath, JSON.stringify({ jobs: probeJobs }, null, 2), 'utf8')
      writeFileSync(scriptPath, '\uFEFF' + buildPsFrameProbeScript(), 'utf8')

      const timeoutMs = Math.max(
        DEFAULT_EMF_TIMEOUT_MS,
        Math.floor(opts.timeoutMs ?? (DEFAULT_EMF_TIMEOUT_MS + pending.length * 3000)),
      )
      const outcome = await spawnWithTimeout(
        opts.spawn,
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        workDir,
        timeoutMs,
      )
      if (outcome.timedOut || 'threw' in outcome || outcome.result.code !== 0) {
        opts.log?.('emfraster crop probe skipped due to powershell error/timeout')
        return result
      }

      for (let i = 0; i < pending.length; i += 1) {
        const p = pending[i]
        const pngBuf = tryReadCachedPng(probePngPaths[i])
        if (pngBuf == null) continue
        const crop = computePngAsymmetricCrop(new Uint8Array(pngBuf.buffer, pngBuf.byteOffset, pngBuf.byteLength)) ?? null
        try {
          writeFileSync(p.cachePath, JSON.stringify({ crop }), 'utf8')
        } catch { /* ignore cache write error */ }
        if (crop != null) {
          for (const k of p.keys) result.set(k, crop)
        }
      }
    } finally {
      if (workDir !== '') {
        try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    }
    return result
  } catch (e) {
    opts.log?.('emfraster crop probe error: ' + (e instanceof Error ? e.message : String(e)))
    return result
  }
}
