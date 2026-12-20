/**
 * 统一图片二进制头与 SVG 尺寸/文本摘要解析及非对称白边检测模块（core 层，零第三方依赖）。
 *
 * 收敛原分散于 `src/ooxml/types-media.ts`、`src/ooxml/png-crop.ts` 与 `src/driver/builtin-fs-tools.ts` 的
 * 重复图像探测逻辑，提供单一真源：
 *  - `parseImageInfo`：识别 PNG / JPEG / GIF / WEBP（VP8/VP8L/VP8X）/ BMP / EMF / WMF / SVG 原始像素宽高；
 *  - `computeEmfAsymmetricCrop` / `computePngAsymmetricCrop` / `resolveCroppedImageDims`：OOXML `<a:srcRect>` 无损裁边；
 *  - `parseRasterHeader` / `parseSvgSummary`：直连文件工具光栅头与 SVG 文本摘要解析。
 */
import { inflateSync } from 'node:zlib'

/** OOXML `<a:srcRect>` 无损裁边比例（单位：1/100000，范围 0..100000） */
export interface ImageCropRect {
  l: number
  t: number
  r: number
  b: number
}

export interface ImageInfo {
  ext: 'png' | 'jpeg' | 'gif' | 'webp' | 'svg' | 'emf' | 'wmf' | 'bmp'
  contentType: string
  widthPx: number
  heightPx: number
  crop?: ImageCropRect
  /** 仅当 parseImageInfo 已对 widthPx/heightPx 扣减过 crop 时记录未裁切原尺寸，供显式裁切覆写时无损重算 */
  rawWidthPx?: number
  rawHeightPx?: number
}

export interface RasterHeaderInfo {
  format: string
  width: number
  height: number
}

export interface SvgSummary {
  width: number
  height: number
  viewBox: string
  readableText: string
}

const UTF8_DEC = new TextDecoder('utf-8', { fatal: false })
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
const MAX_PNG_PIXELS = 25_000_000
const MAX_COMPRESSED_BYTES = 64 * 1024 * 1024
const WHITE_THRESHOLD = 238
const ALPHA_THRESHOLD = 16
const DEFAULT_MAX_SVG_TEXT_CHARS = 16_000

/** 按最终生效的 effectiveCrop 计算图片用于排版宽高比的像素尺寸（杜绝重复扣减或压扁变形） */
export function resolveCroppedImageDims(
  info: ImageInfo,
  effectiveCrop: ImageCropRect | undefined,
): { widthPx: number; heightPx: number } {
  if (effectiveCrop == null) {
    return {
      widthPx: info.rawWidthPx ?? info.widthPx,
      heightPx: info.rawHeightPx ?? info.heightPx,
    }
  }
  if (info.crop != null && effectiveCrop === info.crop) {
    return { widthPx: info.widthPx, heightPx: info.heightPx }
  }
  const baseW = info.rawWidthPx ?? info.widthPx
  const baseH = info.rawHeightPx ?? info.heightPx
  const effWFrac = (100_000 - effectiveCrop.l - effectiveCrop.r) / 100_000
  const effHFrac = (100_000 - effectiveCrop.t - effectiveCrop.b) / 100_000
  if (effWFrac <= 0 || effHFrac <= 0) return { widthPx: baseW, heightPx: baseH }
  return {
    widthPx: Math.max(1, Math.round(baseW * effWFrac)),
    heightPx: Math.max(1, Math.round(baseH * effHFrac)),
  }
}

/**
 * 纯二进制检测标准 EMF 文件的 `rclFrame` 相对真实绘制边界 `rclBounds` 是否存在显著水平非对称空白，
 * 若命中则返回安全的 OOXML `<a:srcRect>` 无损裁边参数（单位 1/100000，四边各留 1% 呼吸边距）；
 * 对非 EMF、头字段缺失、严重越界（> ±3%）、对称留白或正常填满画布的 EMF 一律返回 `undefined`（零误裁）。
 */
export function computeEmfAsymmetricCrop(bytes: Uint8Array): ImageCropRect | undefined {
  if (
    bytes.length < 88 ||
    bytes[40] !== 0x20 || bytes[41] !== 0x45 || bytes[42] !== 0x4d || bytes[43] !== 0x46
  ) {
    return undefined
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== 1) return undefined

  const cbSize = dv.getUint32(4, true)
  const bLeft = dv.getInt32(8, true)
  const bTop = dv.getInt32(12, true)
  const bRight = dv.getInt32(16, true)
  const bBottom = dv.getInt32(20, true)
  const fLeft = dv.getInt32(24, true)
  const fTop = dv.getInt32(28, true)
  const fRight = dv.getInt32(32, true)
  const fBottom = dv.getInt32(36, true)
  const devCx = dv.getInt32(72, true)
  const devCy = dv.getInt32(76, true)
  const mmCx = dv.getInt32(80, true)
  const mmCy = dv.getInt32(84, true)

  const frameW = fRight - fLeft
  const frameH = fBottom - fTop
  const boundsW = bRight - bLeft
  const boundsH = bBottom - bTop
  if (frameW <= 0 || frameH <= 0 || boundsW <= 0 || boundsH <= 0) return undefined
  if (devCx <= 0 || devCy <= 0) return undefined

  // 优先读取 EMF v2+ 的 szlMicrometers（偏移 100..107，微米）降低整数毫米舍入误差，否则回退 szlMillimeters
  let scaleX = 0
  let scaleY = 0
  if (bytes.length >= 108 && cbSize >= 108) {
    const umCx = dv.getInt32(100, true)
    const umCy = dv.getInt32(104, true)
    if (umCx > 0 && umCy > 0) {
      scaleX = (umCx / 10) / devCx
      scaleY = (umCy / 10) / devCy
    }
  }
  if (scaleX <= 0 || scaleY <= 0) {
    if (mmCx <= 0 || mmCy <= 0) return undefined
    scaleX = (mmCx * 100) / devCx
    scaleY = (mmCy * 100) / devCy
  }

  const bLeftMm100 = bLeft * scaleX
  const bRightMm100 = bRight * scaleX
  const bTopMm100 = bTop * scaleY
  const bBottomMm100 = bBottom * scaleY

  if (bRightMm100 <= bLeftMm100 || bBottomMm100 <= bTopMm100) return undefined
  // 允许 ±3% 整数毫米舍入与 rclBounds 闭区间 +1px 误差，严重越界则判定异常坐标系放弃裁切
  const tolX = frameW * 0.03
  const tolY = frameH * 0.03
  if (
    bLeftMm100 < fLeft - tolX ||
    bRightMm100 > fRight + tolX ||
    bTopMm100 < fTop - tolY ||
    bBottomMm100 > fBottom + tolY
  ) {
    return undefined
  }

  const clampedLeft = Math.max(fLeft, Math.min(fRight, bLeftMm100))
  const clampedRight = Math.max(fLeft, Math.min(fRight, bRightMm100))
  const clampedTop = Math.max(fTop, Math.min(fBottom, bTopMm100))
  const clampedBottom = Math.max(fTop, Math.min(fBottom, bBottomMm100))
  if (clampedRight <= clampedLeft || clampedBottom <= clampedTop) return undefined

  const leftMarginRatio = (clampedLeft - fLeft) / frameW
  const rightMarginRatio = (fRight - clampedRight) / frameW
  const topMarginRatio = (clampedTop - fTop) / frameH
  const bottomMarginRatio = (fBottom - clampedBottom) / frameH

  if (
    leftMarginRatio + rightMarginRatio >= 0.95 ||
    topMarginRatio + bottomMarginRatio >= 0.95
  ) {
    return undefined
  }
  if (
    Math.abs(leftMarginRatio - rightMarginRatio) < 0.08 ||
    Math.max(leftMarginRatio, rightMarginRatio) < 0.12
  ) {
    return undefined
  }

  const l = Math.round(Math.max(0, leftMarginRatio - 0.01) * 100_000)
  const t = Math.round(Math.max(0, topMarginRatio - 0.01) * 100_000)
  const r = Math.round(Math.max(0, rightMarginRatio - 0.01) * 100_000)
  const b = Math.round(Math.max(0, bottomMarginRatio - 0.01) * 100_000)

  if (l + r >= 95_000 || t + b >= 95_000) return undefined
  if (l <= 0 && t <= 0 && r <= 0 && b <= 0) return undefined
  return { l, t, r, b }
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

function bytesPerPixelOf(colorType: number): number {
  switch (colorType) {
    case 0: return 1 // Grayscale
    case 2: return 3 // RGB
    case 3: return 1 // Indexed palette
    case 4: return 2 // Grayscale + Alpha
    case 6: return 4 // RGBA
    default: return 0
  }
}

/**
 * 纯 TS 解析 8-bit 非隔行标准 PNG 并扫描可见非白像素包围盒，
 * 命中显著水平非对称白边时返回安全 `<a:srcRect>` 裁切框（单位 1/100000），否则返回 `undefined`。
 */
export function computePngAsymmetricCrop(pngBytes: Uint8Array): ImageCropRect | undefined {
  if (pngBytes == null || pngBytes.length < 33) return undefined
  for (let i = 0; i < PNG_SIG.length; i += 1) {
    if (pngBytes[i] !== PNG_SIG[i]) return undefined
  }

  const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength)
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = -1
  let plte: Uint8Array | null = null
  let trns: Uint8Array | null = null
  const idatChunks: Uint8Array[] = []
  let totalIdatLen = 0
  let sawIhdr = false

  while (offset + 12 <= pngBytes.length) {
    const len = dv.getUint32(offset, false)
    const dataStart = offset + 8
    const dataEnd = dataStart + len
    if (dataEnd + 4 > pngBytes.length) return undefined
    const t0 = pngBytes[offset + 4]
    const t1 = pngBytes[offset + 5]
    const t2 = pngBytes[offset + 6]
    const t3 = pngBytes[offset + 7]

    // IHDR
    if (t0 === 0x49 && t1 === 0x48 && t2 === 0x44 && t3 === 0x52) {
      if (len < 13) return undefined
      width = dv.getUint32(dataStart, false)
      height = dv.getUint32(dataStart + 4, false)
      bitDepth = pngBytes[dataStart + 8]
      colorType = pngBytes[dataStart + 9]
      const compression = pngBytes[dataStart + 10]
      const filter = pngBytes[dataStart + 11]
      const interlace = pngBytes[dataStart + 12]
      if (width <= 0 || height <= 0 || width * height > MAX_PNG_PIXELS) return undefined
      if (bitDepth !== 8 || compression !== 0 || filter !== 0 || interlace !== 0) return undefined
      if (bytesPerPixelOf(colorType) === 0) return undefined
      sawIhdr = true
    } else if (t0 === 0x50 && t1 === 0x4c && t2 === 0x54 && t3 === 0x45) {
      // PLTE
      plte = pngBytes.subarray(dataStart, dataEnd)
    } else if (t0 === 0x74 && t1 === 0x52 && t2 === 0x4e && t3 === 0x53) {
      // tRNS
      trns = pngBytes.subarray(dataStart, dataEnd)
    } else if (t0 === 0x49 && t1 === 0x44 && t2 === 0x41 && t3 === 0x54) {
      // IDAT
      totalIdatLen += len
      if (totalIdatLen > MAX_COMPRESSED_BYTES) return undefined
      idatChunks.push(pngBytes.subarray(dataStart, dataEnd))
    } else if (t0 === 0x49 && t1 === 0x45 && t2 === 0x4e && t3 === 0x44) {
      // IEND
      break
    }

    offset = dataEnd + 4
  }

  if (!sawIhdr || idatChunks.length === 0) return undefined
  if (colorType === 3 && (plte == null || plte.length < 3)) return undefined

  const bpp = bytesPerPixelOf(colorType)
  const stride = width * bpp
  const rowBytes = 1 + stride
  const expectedLen = height * rowBytes
  if (!Number.isSafeInteger(expectedLen) || expectedLen > MAX_PNG_PIXELS * 4 + height) return undefined

  let compressed: Uint8Array
  if (idatChunks.length === 1) {
    compressed = idatChunks[0]
  } else {
    compressed = new Uint8Array(totalIdatLen)
    let pos = 0
    for (const c of idatChunks) {
      compressed.set(c, pos)
      pos += c.length
    }
  }

  let raw: Buffer
  try {
    raw = inflateSync(compressed, { maxOutputLength: expectedLen + 4096 })
  } catch {
    return undefined
  }
  if (raw.length < expectedLen) return undefined

  let prevRow = new Uint8Array(stride)
  let currRow = new Uint8Array(stride)
  const rowCounts = new Int32Array(height)
  const colCounts = new Int32Array(width)

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * rowBytes
    const filterType = raw[rowOff]
    const srcOff = rowOff + 1

    if (filterType === 0) {
      currRow.set(raw.subarray(srcOff, srcOff + stride))
    } else if (filterType === 1) {
      for (let i = 0; i < stride; i += 1) {
        const a = i >= bpp ? currRow[i - bpp] : 0
        currRow[i] = (raw[srcOff + i] + a) & 0xff
      }
    } else if (filterType === 2) {
      for (let i = 0; i < stride; i += 1) {
        currRow[i] = (raw[srcOff + i] + prevRow[i]) & 0xff
      }
    } else if (filterType === 3) {
      for (let i = 0; i < stride; i += 1) {
        const a = i >= bpp ? currRow[i - bpp] : 0
        currRow[i] = (raw[srcOff + i] + ((a + prevRow[i]) >> 1)) & 0xff
      }
    } else if (filterType === 4) {
      for (let i = 0; i < stride; i += 1) {
        const a = i >= bpp ? currRow[i - bpp] : 0
        const b = prevRow[i]
        const c = i >= bpp ? prevRow[i - bpp] : 0
        currRow[i] = (raw[srcOff + i] + paethPredictor(a, b, c)) & 0xff
      }
    } else {
      return undefined
    }

    let rCount = 0
    if (colorType === 2) {
      for (let x = 0, o = 0; x < width; x += 1, o += 3) {
        if (currRow[o] < WHITE_THRESHOLD || currRow[o + 1] < WHITE_THRESHOLD || currRow[o + 2] < WHITE_THRESHOLD) {
          rCount += 1
          colCounts[x] += 1
        }
      }
    } else if (colorType === 6) {
      for (let x = 0, o = 0; x < width; x += 1, o += 4) {
        if (
          currRow[o + 3] > ALPHA_THRESHOLD &&
          (currRow[o] < WHITE_THRESHOLD || currRow[o + 1] < WHITE_THRESHOLD || currRow[o + 2] < WHITE_THRESHOLD)
        ) {
          rCount += 1
          colCounts[x] += 1
        }
      }
    } else if (colorType === 0) {
      for (let x = 0; x < width; x += 1) {
        if (currRow[x] < WHITE_THRESHOLD) {
          rCount += 1
          colCounts[x] += 1
        }
      }
    } else if (colorType === 4) {
      for (let x = 0, o = 0; x < width; x += 1, o += 2) {
        if (currRow[o + 1] > ALPHA_THRESHOLD && currRow[o] < WHITE_THRESHOLD) {
          rCount += 1
          colCounts[x] += 1
        }
      }
    } else if (colorType === 3 && plte != null) {
      for (let x = 0; x < width; x += 1) {
        const idx = currRow[x]
        const po = idx * 3
        if (po + 2 >= plte.length) continue
        const a = trns != null && idx < trns.length ? trns[idx] : 255
        if (
          a > ALPHA_THRESHOLD &&
          (plte[po] < WHITE_THRESHOLD || plte[po + 1] < WHITE_THRESHOLD || plte[po + 2] < WHITE_THRESHOLD)
        ) {
          rCount += 1
          colCounts[x] += 1
        }
      }
    }
    rowCounts[y] = rCount

    const swap = prevRow
    prevRow = currRow
    currRow = swap
  }

  // 抗噪点保护：兼顾扫描件淡灰杂点与细表格边框线
  const minColPx = Math.max(3, Math.floor(height * 0.004))
  const minRowPx = Math.max(3, Math.floor(width * 0.004))

  let minX = 0
  while (minX < width && colCounts[minX] < minColPx) minX += 1
  if (minX >= width) return undefined

  let maxX = width - 1
  while (maxX > minX && colCounts[maxX] < minColPx) maxX -= 1

  // 扫描边缘孤立细黑线容错：仅在最左/最右 <= 2% 边缘内存在 <= 2% 宽的非白边线，且紧随 >= 12% 连续空白带时跨越定位主区域
  const maxEdgePx = Math.max(1, Math.floor(width * 0.02))
  const minGapPx = Math.ceil(width * 0.12)

  if (minX <= maxEdgePx) {
    let bandEnd = minX
    while (bandEnd <= maxX && colCounts[bandEnd] >= minColPx) bandEnd += 1
    if (bandEnd - minX <= maxEdgePx && bandEnd <= maxEdgePx + 1) {
      let nextX = bandEnd
      while (nextX <= maxX && colCounts[nextX] < minColPx) nextX += 1
      if (nextX <= maxX && nextX - bandEnd >= minGapPx) {
        minX = nextX
      }
    }
  }

  if (width - 1 - maxX <= maxEdgePx) {
    let bandStart = maxX
    while (bandStart >= minX && colCounts[bandStart] >= minColPx) bandStart -= 1
    if (maxX - bandStart <= maxEdgePx && width - 1 - bandStart <= maxEdgePx + 1) {
      let prevX = bandStart
      while (prevX >= minX && colCounts[prevX] < minColPx) prevX -= 1
      if (prevX >= minX && bandStart - prevX >= minGapPx) {
        maxX = prevX
      }
    }
  }

  let minY = 0
  while (minY < height && rowCounts[minY] < minRowPx) minY += 1
  if (minY >= height) return undefined

  let maxY = height - 1
  while (maxY > minY && rowCounts[maxY] < minRowPx) maxY -= 1

  const leftRatio = minX / width
  const rightRatio = (width - 1 - maxX) / width
  const topRatio = minY / height
  const bottomRatio = (height - 1 - maxY) / height

  if (1 - leftRatio - rightRatio <= 0.05 || 1 - topRatio - bottomRatio <= 0.05) {
    return undefined
  }
  if (Math.max(leftRatio, rightRatio) < 0.14 || Math.abs(leftRatio - rightRatio) < 0.08) {
    return undefined
  }

  const l = Math.round(Math.max(0, leftRatio - 0.015) * 100_000)
  const t = Math.round(Math.max(0, topRatio - 0.015) * 100_000)
  const r = Math.round(Math.max(0, rightRatio - 0.015) * 100_000)
  const b = Math.round(Math.max(0, bottomRatio - 0.015) * 100_000)

  if (l + r >= 95_000 || t + b >= 95_000) return undefined
  if (l <= 0 && t <= 0 && r <= 0 && b <= 0) return undefined
  return { l, t, r, b }
}

function parseSvgLengthPx(raw: string | undefined): number | null {
  if (raw == null) return null
  const s = raw.trim()
  if (s === '' || s.endsWith('%')) return null
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|pt|cm|mm|in|pc)?$/i.exec(s)
  if (m == null) return null
  const v = Number(m[1])
  if (!Number.isFinite(v) || v <= 0) return null
  const unit = (m[2] ?? 'px').toLowerCase()
  switch (unit) {
    case 'pt': return v * (96 / 72)
    case 'cm': return v * (96 / 2.54)
    case 'mm': return v * (96 / 25.4)
    case 'in': return v * 96
    case 'pc': return v * 16
    default: return v
  }
}

function parseSvgImageInfo(bytes: Uint8Array): ImageInfo | null {
  const probeLen = Math.min(bytes.length, 2048)
  const probe = UTF8_DEC.decode(bytes.subarray(0, probeLen)).replace(/^\uFEFF/, '').trimStart()
  if (!probe.startsWith('<')) return null
  if (!/<svg(?=[\s>/])/i.test(probe)) return null
  const headText = bytes.length > probeLen
    ? UTF8_DEC.decode(bytes.subarray(0, Math.min(bytes.length, 8192))).replace(/^\uFEFF/, '')
    : probe
  const tagMatch = /<svg\b((?:"[^"]*"|'[^']*'|[^'">])*)>/i.exec(headText)
  if (tagMatch == null) return null
  const attrs = tagMatch[1] ?? ''

  const wMatch = /(?:^|\s)width\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  const hMatch = /(?:^|\s)height\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  const vbMatch = /(?:^|\s)viewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)

  const attrW = parseSvgLengthPx(wMatch?.[1] ?? wMatch?.[2])
  const attrH = parseSvgLengthPx(hMatch?.[1] ?? hMatch?.[2])

  let vbW: number | null = null
  let vbH: number | null = null
  const vbRaw = (vbMatch?.[1] ?? vbMatch?.[2] ?? '').trim()
  if (vbRaw !== '') {
    const nums = vbRaw.split(/[\s,]+/).map(Number)
    if (nums.length >= 4 && Number.isFinite(nums[2]) && Number.isFinite(nums[3]) && nums[2] > 0 && nums[3] > 0) {
      vbW = nums[2]
      vbH = nums[3]
    }
  }

  let widthPx: number
  let heightPx: number
  if (attrW != null && attrH != null) {
    widthPx = attrW
    heightPx = attrH
  } else if (attrW != null) {
    widthPx = attrW
    heightPx = vbW != null && vbH != null ? attrW * (vbH / vbW) : (vbH ?? 800)
  } else if (attrH != null) {
    heightPx = attrH
    widthPx = vbW != null && vbH != null ? attrH * (vbW / vbH) : (vbW ?? 1200)
  } else if (vbW != null && vbH != null) {
    widthPx = vbW
    heightPx = vbH
  } else {
    widthPx = 1200
    heightPx = 800
  }

  return {
    ext: 'svg',
    contentType: 'image/svg+xml',
    widthPx: Math.max(1, Math.round(widthPx)),
    heightPx: Math.max(1, Math.round(heightPx)),
  }
}

function parseWebpDimensions(b: Uint8Array): { widthPx: number; heightPx: number } | null {
  if (b.length < 25) return null
  if (
    b[0] !== 0x52 || b[1] !== 0x49 || b[2] !== 0x46 || b[3] !== 0x46 ||
    b[8] !== 0x57 || b[9] !== 0x45 || b[10] !== 0x42 || b[11] !== 0x50
  ) {
    return null
  }
  const c0 = b[12]
  const c1 = b[13]
  const c2 = b[14]
  const c3 = b[15]
  // VP8 (lossy)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
    if (b.length < 30 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null
    const widthPx = (b[26] | (b[27] << 8)) & 0x3fff
    const heightPx = (b[28] | (b[29] << 8)) & 0x3fff
    return widthPx > 0 && heightPx > 0 ? { widthPx, heightPx } : null
  }
  // VP8L (lossless)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c) {
    if (b.length < 25 || b[20] !== 0x2f) return null
    const bits = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0
    const widthPx = (bits & 0x3fff) + 1
    const heightPx = ((bits >>> 14) & 0x3fff) + 1
    return widthPx > 0 && heightPx > 0 ? { widthPx, heightPx } : null
  }
  // VP8X (extended)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    if (b.length < 30) return null
    const widthPx = (b[24] | (b[25] << 8) | (b[26] << 16)) + 1
    const heightPx = (b[27] | (b[28] << 8) | (b[29] << 16)) + 1
    return widthPx > 0 && heightPx > 0 ? { widthPx, heightPx } : null
  }
  return null
}

/** 纯字节解析 PNG / JPEG / GIF / WEBP / BMP / EMF / WMF / SVG 原始像素宽高 */
export function parseImageInfo(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length < 10) return null
  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width@16, height@20 (BE)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const widthPx = dv.getUint32(16, false)
    const heightPx = dv.getUint32(20, false)
    if (widthPx > 0 && heightPx > 0) {
      return { ext: 'png', contentType: 'image/png', widthPx, heightPx }
    }
    return null
  }
  // GIF: GIF87a / GIF89a, width@6, height@8 (LE)
  if (
    bytes.length >= 10 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const widthPx = dv.getUint16(6, true)
    const heightPx = dv.getUint16(8, true)
    if (widthPx > 0 && heightPx > 0) {
      return { ext: 'gif', contentType: 'image/gif', widthPx, heightPx }
    }
    return null
  }
  // WEBP: RIFF....WEBP (VP8 / VP8L / VP8X)
  if (
    bytes.length >= 16 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    const webp = parseWebpDimensions(bytes)
    if (webp != null) {
      return { ext: 'webp', contentType: 'image/webp', widthPx: webp.widthPx, heightPx: webp.heightPx }
    }
    return null
  }
  // BMP: 'BM' (42 4D), width@18 (int32 LE), height@22 (int32 LE, 可负表示 top-down)
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const widthPx = dv.getInt32(18, true)
    const heightPx = Math.abs(dv.getInt32(22, true))
    if (widthPx > 0 && heightPx > 0) {
      return { ext: 'bmp', contentType: 'image/bmp', widthPx, heightPx }
    }
    return null
  }
  // EMF (Enhanced Metafile): length>=88, EMR_HEADER(1)@0..3 (uint32 LE), ' EMF'@40..43
  if (
    bytes.length >= 88 &&
    bytes[40] === 0x20 && bytes[41] === 0x45 && bytes[42] === 0x4d && bytes[43] === 0x46
  ) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (dv.getUint32(0, true) === 1) {
      // 优先读取 rclFrame (offset 24..39, 0.01 mm 单位) 按 96 DPI 换算
      const frameW = dv.getInt32(32, true) - dv.getInt32(24, true)
      const frameH = dv.getInt32(36, true) - dv.getInt32(28, true)
      let widthPx = 0
      let heightPx = 0
      if (frameW > 0 && frameH > 0) {
        widthPx = Math.max(1, Math.round(((frameW / 100) / 25.4) * 96))
        heightPx = Math.max(1, Math.round(((frameH / 100) / 25.4) * 96))
      } else {
        // 回退读取 rclBounds (offset 8..23, 像素坐标)
        const boundsW = dv.getInt32(16, true) - dv.getInt32(8, true)
        const boundsH = dv.getInt32(20, true) - dv.getInt32(12, true)
        if (boundsW > 0 && boundsH > 0) {
          widthPx = boundsW
          heightPx = boundsH
        } else {
          widthPx = 800
          heightPx = 600
        }
      }
      const rawWidthPx = widthPx
      const rawHeightPx = heightPx
      const crop = computeEmfAsymmetricCrop(bytes)
      if (crop != null) {
        const effWFrac = (100_000 - crop.l - crop.r) / 100_000
        const effHFrac = (100_000 - crop.t - crop.b) / 100_000
        if (effWFrac > 0 && effHFrac > 0) {
          widthPx = Math.max(1, Math.round(rawWidthPx * effWFrac))
          heightPx = Math.max(1, Math.round(rawHeightPx * effHFrac))
        }
      }
      return {
        ext: 'emf',
        contentType: 'image/x-emf',
        widthPx,
        heightPx,
        ...(crop != null ? { crop, rawWidthPx, rawHeightPx } : {}),
      }
    }
  }
  // WMF (Aldus Placeable Metafile): length>=22, key=0x9AC6CDD7@0..3 (uint32 LE)
  if (bytes.length >= 22) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (dv.getUint32(0, true) === 0x9ac6cdd7) {
      const left = dv.getInt16(6, true)
      const top = dv.getInt16(8, true)
      const right = dv.getInt16(10, true)
      const bottom = dv.getInt16(12, true)
      const rawInch = dv.getUint16(14, true)
      const inch = rawInch > 0 ? rawInch : 1440
      const wUnits = Math.abs(right - left)
      const hUnits = Math.abs(bottom - top)
      const widthPx = wUnits > 0 && hUnits > 0 ? Math.max(1, Math.round((wUnits / inch) * 96)) : 800
      const heightPx = wUnits > 0 && hUnits > 0 ? Math.max(1, Math.round((hUnits / inch) * 96)) : 600
      return { ext: 'wmf', contentType: 'image/x-wmf', widthPx, heightPx }
    }
  }
  // JPEG: FF D8 ... SOF0..SOF15 (except C4, C8, CC)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 1 < bytes.length) {
      while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
      if (offset >= bytes.length) break
      const marker = bytes[offset]
      offset += 1
      if (marker === 0xd9 || marker === 0xda) break
      if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue
      if (offset + 2 > bytes.length) break
      const segLen = (bytes[offset] << 8) | bytes[offset + 1]
      if (segLen < 2) break
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isSof && segLen >= 7 && offset + 7 <= bytes.length) {
        const heightPx = (bytes[offset + 3] << 8) | bytes[offset + 4]
        const widthPx = (bytes[offset + 5] << 8) | bytes[offset + 6]
        if (widthPx > 0 && heightPx > 0) {
          return { ext: 'jpeg', contentType: 'image/jpeg', widthPx, heightPx }
        }
        return null
      }
      if (offset + segLen > bytes.length) break
      offset += segLen
    }
  }
  return parseSvgImageInfo(bytes)
}

/** 轻量光栅图片文件头识别（供直连文件工具 `read_image` 复用） */
export function parseRasterHeader(head: Uint8Array, extHint = ''): RasterHeaderInfo {
  const info = parseImageInfo(head)
  if (info != null && (info.ext === 'png' || info.ext === 'jpeg' || info.ext === 'gif' || info.ext === 'webp' || info.ext === 'bmp')) {
    return { format: info.ext, width: info.widthPx, height: info.heightPx }
  }
  const cleanExt = String(extHint ?? '').replace(/^\./, '').toLowerCase()
  return { format: cleanExt === 'jpg' ? 'jpeg' : (cleanExt || 'unknown'), width: 0, height: 0 }
}

function decodeBasicXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function parseSvgNumericAttr(raw: string | undefined): number {
  if (raw == null) return 0
  const m = /^\s*([0-9]+(?:\.[0-9]+)?)/.exec(raw)
  if (m == null) return 0
  const n = Number.parseFloat(m[1])
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

/** 解析 SVG 尺寸、viewBox 与可读文本标签摘要 */
export function parseSvgSummary(svgText: string, maxTextChars = DEFAULT_MAX_SVG_TEXT_CHARS): SvgSummary {
  const openTagMatch = /<svg\b([^>]*)>/i.exec(svgText)
  const attrs = openTagMatch?.[1] ?? ''
  const readAttr = (name: string): string | undefined => {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attrs)
    return m != null ? (m[1] ?? m[2] ?? '').trim() : undefined
  }
  let width = parseSvgNumericAttr(readAttr('width'))
  let height = parseSvgNumericAttr(readAttr('height'))
  const viewBox = readAttr('viewBox') ?? ''
  if ((width === 0 || height === 0) && viewBox !== '') {
    const parts = viewBox.split(/[\s,]+/).map((s) => Number.parseFloat(s)).filter((n) => Number.isFinite(n))
    if (parts.length >= 4) {
      if (width === 0 && parts[2] > 0) width = Math.round(parts[2])
      if (height === 0 && parts[3] > 0) height = Math.round(parts[3])
    }
  }

  const labels: string[] = []
  const labelRe = /<(?:title|desc|text|tspan)\b[^>]*>([\s\S]*?)<\/(?:title|desc|text|tspan)>/gi
  let m: RegExpExecArray | null
  while ((m = labelRe.exec(svgText)) !== null) {
    const stripped = decodeBasicXmlEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    if (stripped !== '' && !labels.includes(stripped)) {
      labels.push(stripped)
      if (labels.length >= 120) break
    }
  }
  const readableRaw = labels.length > 0
    ? labels.join('\n')
    : svgText.slice(0, maxTextChars)
  const readableText = readableRaw.length > maxTextChars
    ? readableRaw.slice(0, maxTextChars) + '\n…（SVG 文本已按上限截断）'
    : readableRaw
  return { width, height, viewBox, readableText }
}
