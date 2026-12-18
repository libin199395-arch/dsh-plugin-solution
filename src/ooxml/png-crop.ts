/**
 * 纯 TypeScript PNG 像素级水平非对称白边检测器（docout 层，仅依赖 Node 内置 `node:zlib`）。
 *
 * 用途：
 *  - 为无损 PNG 扫描件及 EMF/WMF 全画幅光栅探测位图检测单侧明显水平空白（如报价表左侧留白 25%–35%），
 *    输出标准 OOXML `<a:srcRect>` 裁切比例（0..100000，四边各留 1.5% 呼吸边距）；
 *  - 严格防误裁：仅当 `Math.max(leftRatio, rightRatio) >= 0.14 && Math.abs(leftRatio - rightRatio) >= 0.08`
 *    且有效内容占比 >= 5% 时触发；对称留白、全白图、隔行扫描或超大异常图一律返回 `undefined`。
 */
import { inflateSync } from 'node:zlib'
import type { ImageCropRect } from './types-media.js'

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
const MAX_PNG_PIXELS = 25_000_000
const MAX_COMPRESSED_BYTES = 64 * 1024 * 1024
const WHITE_THRESHOLD = 238
const ALPHA_THRESHOLD = 16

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
