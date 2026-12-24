/**
 * 纯 TypeScript 零外部依赖 `.pdf` 页面内嵌图像探测与提取模块（core 层，兼容鸿蒙 DSHM）。
 *
 * 能力边界：
 *  - 仅依赖 Node 内置 `node:crypto` / `node:fs` / `node:path` / `node:zlib` 与同层 `pdfparse.ts` / `imgmeta.ts` / `fsretry.ts`；
 *  - 按 PDF 页面树与内容流 `Do` 调用顺序提取每页内嵌图像（支持 `/Form` XObject 递归展开）；
 *  - 原生支持四大扫描件与嵌入式图像编码：
 *      1) `/DCTDecode`（JPEG，含 `[/FlateDecode /DCTDecode]`、`[/ASCII85Decode /DCTDecode]` 级联）→ 直接输出 `.jpg`；
 *      2) `/CCITTFaxDecode`（ITU-T T.6 Group 4 `K<0`、T.4 Group 3 1D `K=0` 与 2D 混合 `K>0`，含扩展码表、`BlackIs1`、`EncodedByteAlign`、`/Decode`）→ 解码并打包为标准 1-bit 灰度 `.png`；
 *      3) `/FlateDecode` 与无压缩原始位图（`DeviceGray` / `DeviceRGB` / `ICCBased` / `Indexed`，支持 TIFF Predictor 2、PNG Predictor 10–15 与 `/SMask` 透明通道）→ 打包为标准 `.png`；
 *      4) 对暂不支持的特殊编码（如 `/JBIG2Decode`、`/JPXDecode`）返回清晰诊断，绝不输出坏图或抛未捕获异常。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, resolve as resolvePath } from 'node:path'
import { deflateSync, inflateRawSync, inflateSync } from 'node:zlib'
import { writeFileAtomic } from './fsretry.js'
import { parseImageInfo } from './imgmeta.js'
import {
  collectOrderedPdfPageIds,
  decodePdfStreamIfNeeded,
  extractPdfDictBlock,
  getPdfPageResourcesDict,
  MAX_PDF_BYTES,
  parsePdfIndirectObjects,
  type PdfIndirectObj,
} from './pdfparse.js'

export const MAX_PDF_EXTRACT_PAGES = 50
export const MAX_PDF_IMAGE_PIXELS = 25_000_000

export interface PdfPageImageSummary {
  page: number
  objId: number
  width: number
  height: number
  filters: string[]
  extractable: boolean
  reason?: string
}

export interface InspectPdfImagesResult {
  ok: true
  pageCount: number
  totalImages: number
  extractableCount: number
  unsupportedFilters: string[]
  images: PdfPageImageSummary[]
}

export interface InspectPdfImagesFailure {
  ok: false
  error: string
}

export interface ExtractedPdfImage {
  page: number
  pageIndex: number
  objId: number
  ext: 'png' | 'jpg'
  widthPx: number
  heightPx: number
  rotate: number
  bytes: Buffer
  sha1: string
}

export interface SkippedPdfImage {
  page: number
  objId: number
  filters: string[]
  reason: string
}

export type ExtractPdfImagesResult =
  | {
    ok: true
    pageCount: number
    images: ExtractedPdfImage[]
    skipped: SkippedPdfImage[]
    warnings: string[]
  }
  | { ok: false; error: string }

export interface ExtractPdfImagesOpts {
  /** 仅提取指定 1 起始页码数组（省略时提取全部页面，受 maxPages 限制） */
  pages?: readonly number[]
  /** 单次最多提取页数（默认 50） */
  maxPages?: number
  /** PDF 体积上限（默认 30MB） */
  maxBytes?: number
}

export interface SavedPdfImageEntry {
  page: number
  pageIndex: number
  relPath: string
  absPath: string
  ext: 'png' | 'jpg'
  widthPx: number
  heightPx: number
  rotate: number
  bytes: number
  sha1: string
  reused: boolean
}

export type ExtractPdfToProjectResult =
  | {
    ok: true
    pageCount: number
    saved: SavedPdfImageEntry[]
    skipped: SkippedPdfImage[]
    warnings: string[]
    markdown: string
  }
  | { ok: false; error: string }

/* ---------------- PNG 打包器（纯 TS + Node 内置 zlib） ---------------- */

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.allocUnsafe(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 4, 'ascii')
  if (data.length > 0) Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8)
  const crcVal = crc32(out.subarray(4, 8 + data.length))
  out.writeUInt32BE(crcVal, 8 + data.length)
  return out
}

export function encodePngBuffer(opts: {
  width: number
  height: number
  bitDepth: 1 | 2 | 4 | 8
  colorType: 0 | 2 | 3 | 4 | 6
  scanlines: Uint8Array
  palette?: Uint8Array
}): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.allocUnsafe(13)
  ihdr.writeUInt32BE(opts.width, 0)
  ihdr.writeUInt32BE(opts.height, 4)
  ihdr[8] = opts.bitDepth
  ihdr[9] = opts.colorType
  ihdr[10] = 0 // deflate compression
  ihdr[11] = 0 // adaptive filter
  ihdr[12] = 0 // non-interlaced

  const chunks: Buffer[] = [sig, pngChunk('IHDR', ihdr)]
  if (opts.colorType === 3 && opts.palette != null && opts.palette.length >= 3) {
    chunks.push(pngChunk('PLTE', opts.palette))
  }
  const compressed = deflateSync(opts.scanlines, { level: 6 })
  chunks.push(pngChunk('IDAT', compressed))
  chunks.push(pngChunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(chunks)
}

/* ---------------- ITU-T T.4 / T.6（CCITT Group 3 / Group 4）解码器 ---------------- */

const CCITT_WHITE_TERM: readonly string[] = [
  '00110101', '000111', '0111', '1000', '1011', '1100', '1110', '1111',
  '10011', '10100', '00111', '01000', '001000', '000011', '110100', '110101',
  '101010', '101011', '0100111', '0001100', '0001000', '0010111', '0000011', '0000100',
  '0101000', '0101011', '0010011', '0100100', '0011000', '00000010', '00000011', '00011010',
  '00011011', '00010010', '00010011', '00010100', '00010101', '00010110', '00010111', '00101000',
  '00101001', '00101010', '00101011', '00101100', '00101101', '00000100', '00000101', '00001010',
  '00001011', '01010010', '01010011', '01010100', '01010101', '00100100', '00100101', '01011000',
  '01011001', '01011010', '01011011', '01001010', '01001011', '00110010', '00110011', '00110100',
]

const CCITT_WHITE_MAKEUP: ReadonlyArray<readonly [string, number]> = [
  ['11011', 64], ['10010', 128], ['010111', 192], ['0110111', 256],
  ['00110110', 320], ['00110111', 384], ['01100100', 448], ['01100101', 512],
  ['01101000', 576], ['01100111', 640], ['011001100', 704], ['011001101', 768],
  ['011010010', 832], ['011010011', 896], ['011010100', 960], ['011010101', 1024],
  ['011010110', 1088], ['011010111', 1152], ['011011000', 1216], ['011011001', 1280],
  ['011011010', 1344], ['011011011', 1408], ['010011000', 1472], ['010011001', 1536],
  ['010011010', 1600], ['011000', 1664], ['010011011', 1728],
]

const CCITT_BLACK_TERM: readonly string[] = [
  '0000110111', '010', '11', '10', '011', '0011', '0010', '00011',
  '000101', '000100', '0000100', '0000101', '0000111', '00000100', '00000111', '000011000',
  '0000010111', '0000011000', '0000001000', '00001100111', '00001101000', '00001101100', '00000110111', '00000101000',
  '00000010111', '00000011000', '000011001010', '000011001011', '000011001100', '000011001101', '000001101000', '000001101001',
  '000001101010', '000001101011', '000011010010', '000011010011', '000011010100', '000011010101', '000011010110', '000011010111',
  '000001101100', '000001101101', '000011011010', '000011011011', '000001010100', '000001010101', '000001010110', '000001010111',
  '000001100100', '000001100101', '000001010010', '000001010011', '000000100100', '000000110111', '000000111000', '000000100111',
  '000000101000', '000001011000', '000001011001', '000000101011', '000000101100', '000001011010', '000001100110', '000001100111',
]

const CCITT_BLACK_MAKEUP: ReadonlyArray<readonly [string, number]> = [
  ['0000001111', 64], ['000011001000', 128], ['000011001001', 192], ['000001011011', 256],
  ['000000110011', 320], ['000000110100', 384], ['000000110101', 448], ['0000001101100', 512],
  ['0000001101101', 576], ['0000001001010', 640], ['0000001001011', 704], ['0000001001100', 768],
  ['0000001001101', 832], ['0000001110010', 896], ['0000001110011', 960], ['0000001110100', 1024],
  ['0000001110101', 1088], ['0000001110110', 1152], ['0000001110111', 1216], ['0000001010010', 1280],
  ['0000001010011', 1344], ['0000001010100', 1408], ['0000001010101', 1472], ['0000001011010', 1536],
  ['0000001011011', 1600], ['0000001100100', 1664], ['0000001100101', 1728],
]

const CCITT_COMMON_MAKEUP: ReadonlyArray<readonly [string, number]> = [
  ['00000001000', 1792], ['00000001100', 1856], ['00000001101', 1920],
  ['000000010010', 1984], ['000000010011', 2048], ['000000010100', 2112],
  ['000000010101', 2176], ['000000010110', 2240], ['000000010111', 2304],
  ['000000011100', 2368], ['000000011101', 2432], ['000000011110', 2496],
  ['000000011111', 2560],
]

interface HuffNode {
  zero: HuffNode | null
  one: HuffNode | null
  value: number | null
}

function buildHuffTree(entries: ReadonlyArray<readonly [string, number]>): HuffNode {
  const root: HuffNode = { zero: null, one: null, value: null }
  for (const [bits, val] of entries) {
    let cur = root
    for (let i = 0; i < bits.length; i += 1) {
      if (bits[i] === '0') {
        if (cur.zero == null) cur.zero = { zero: null, one: null, value: null }
        cur = cur.zero
      } else {
        if (cur.one == null) cur.one = { zero: null, one: null, value: null }
        cur = cur.one
      }
    }
    cur.value = val
  }
  return root
}

const RUN_EOL = -2
const WHITE_TREE: HuffNode = buildHuffTree([
  ...CCITT_WHITE_TERM.map((b, i) => [b, i] as const),
  ...CCITT_WHITE_MAKEUP,
  ...CCITT_COMMON_MAKEUP,
  ['000000000001', RUN_EOL],
])
const BLACK_TREE: HuffNode = buildHuffTree([
  ...CCITT_BLACK_TERM.map((b, i) => [b, i] as const),
  ...CCITT_BLACK_MAKEUP,
  ...CCITT_COMMON_MAKEUP,
  ['000000000001', RUN_EOL],
])

// 2D 模式编码（ITU-T T.6 / T.4 2D）
const MODE_PASS = 100
const MODE_HORIZ = 101
const MODE_V0 = 0
const MODE_VR1 = 1
const MODE_VR2 = 2
const MODE_VR3 = 3
const MODE_VL1 = -1
const MODE_VL2 = -2
const MODE_VL3 = -3
const MODE_EOL = 200

const MODE_2D_TREE: HuffNode = buildHuffTree([
  ['1', MODE_V0],
  ['011', MODE_VR1],
  ['000011', MODE_VR2],
  ['0000011', MODE_VR3],
  ['010', MODE_VL1],
  ['000010', MODE_VL2],
  ['0000010', MODE_VL3],
  ['0001', MODE_PASS],
  ['001', MODE_HORIZ],
  ['000000000001', MODE_EOL],
])

class MsbBitReader {
  readonly data: Uint8Array
  readonly totalBits: number
  pos = 0

  constructor(data: Uint8Array) {
    this.data = data
    this.totalBits = data.length * 8
  }

  eof(): boolean {
    return this.pos >= this.totalBits
  }

  readBit(): number {
    if (this.pos >= this.totalBits) return -1
    const b = (this.data[this.pos >>> 3] >>> (7 - (this.pos & 7))) & 1
    this.pos += 1
    return b
  }

  alignByte(): void {
    const rem = this.pos & 7
    if (rem !== 0) this.pos += 8 - rem
  }

  /** 读取前缀树符号；对 11+ 个连续 0 后接 1 的填充 EOL 自动兼容 */
  decodeTree(root: HuffNode, allowEolFill = true): number | null {
    let cur: HuffNode | null = root
    let zeroCount = 0
    while (cur != null) {
      const bit = this.readBit()
      if (bit < 0) return null
      if (bit === 0) {
        zeroCount += 1
        if (cur.zero != null) {
          cur = cur.zero
        } else if (allowEolFill && zeroCount >= 11) {
          // 跳过填充 0 直到遇到 EOL 终止位 1
          while (true) {
            const nb = this.readBit()
            if (nb < 0) return null
            if (nb === 1) return root === MODE_2D_TREE ? MODE_EOL : RUN_EOL
          }
        } else {
          return null
        }
      } else {
        cur = cur.one
        zeroCount = 0
      }
      if (cur != null && cur.value !== null) {
        return cur.value
      }
    }
    return null
  }

  /** 若当前位置起存在至少 11 个 0 + 1 的 EOL，则消费并返回 true，否则回退位置 */
  tryConsumeEol(): boolean {
    const saved = this.pos
    let zeros = 0
    while (this.pos < this.totalBits) {
      const bit = this.readBit()
      if (bit === 0) {
        zeros += 1
        if (zeros > 64) {
          this.pos = saved
          return false
        }
      } else if (bit === 1) {
        if (zeros >= 11) return true
        this.pos = saved
        return false
      } else {
        break
      }
    }
    this.pos = saved
    return false
  }
}

export interface CcittDecodeParams {
  columns: number
  rows: number
  k: number
  endOfLine?: boolean
  encodedByteAlign?: boolean
  blackIs1?: boolean
  invertDecode?: boolean
}

function findB1(refLine: Uint8Array, a0: number, color: number, width: number): number {
  const start = a0 < 0 ? 0 : a0
  for (let i = start; i < width; i += 1) {
    const cur = refLine[i]
    const prev = i === 0 ? 0 : refLine[i - 1]
    if (cur !== prev && cur !== color && i > a0) {
      return i
    }
    if (i === 0 && a0 < 0 && cur !== color) {
      return 0
    }
  }
  return width
}

function findB2(refLine: Uint8Array, b1: number, width: number): number {
  if (b1 >= width) return width
  const c = refLine[b1]
  for (let i = b1 + 1; i < width; i += 1) {
    if (refLine[i] !== c) return i
  }
  return width
}

function decodeCcittRun(reader: MsbBitReader, color: number): number | null {
  const tree = color === 0 ? WHITE_TREE : BLACK_TREE
  let total = 0
  for (let guard = 0; guard < 64; guard += 1) {
    const v = reader.decodeTree(tree, true)
    if (v === null) return null
    if (v === RUN_EOL) return RUN_EOL
    total += v
    if (v < 64) return total
  }
  return null
}

function decodeCcitt1DLine(reader: MsbBitReader, curLine: Uint8Array, width: number): 'ok' | 'eof' | 'err' {
  curLine.fill(0)
  let a0 = 0
  let color = 0
  while (a0 < width) {
    const run = decodeCcittRun(reader, color)
    if (run === null) return a0 === 0 ? 'eof' : 'err'
    if (run === RUN_EOL) {
      return a0 === 0 ? 'eof' : 'ok'
    }
    const end = Math.min(width, a0 + run)
    if (color === 1) curLine.fill(1, a0, end)
    a0 = end
    color = 1 - color
  }
  return 'ok'
}

function decodeCcitt2DLine(
  reader: MsbBitReader,
  refLine: Uint8Array,
  curLine: Uint8Array,
  width: number,
): 'ok' | 'eof' | 'err' {
  curLine.fill(0)
  let a0 = -1
  let color = 0
  let safety = 0
  const maxOps = width * 2 + 16
  while (a0 < width && safety < maxOps) {
    safety += 1
    const mode = reader.decodeTree(MODE_2D_TREE, true)
    if (mode === null) return a0 < 0 ? 'eof' : 'err'
    if (mode === MODE_EOL) {
      if (a0 < 0) {
        // 连续两个 EOL = EOFB；单个 EOL 视为行前同步码继续本行
        if (reader.tryConsumeEol()) return 'eof'
        continue
      }
      return 'ok'
    }
    const b1 = findB1(refLine, a0, color, width)
    if (mode === MODE_PASS) {
      const b2 = findB2(refLine, b1, width)
      const start = a0 < 0 ? 0 : a0
      if (color === 1 && b2 > start) curLine.fill(1, start, b2)
      a0 = b2
      continue
    }
    if (mode === MODE_HORIZ) {
      const r1 = decodeCcittRun(reader, color)
      if (r1 === null || r1 === RUN_EOL) return 'err'
      const r2 = decodeCcittRun(reader, 1 - color)
      if (r2 === null || r2 === RUN_EOL) return 'err'
      const start = a0 < 0 ? 0 : a0
      const mid = Math.min(width, start + r1)
      const end = Math.min(width, mid + r2)
      if (color === 1 && mid > start) curLine.fill(1, start, mid)
      if (color === 0 && end > mid) curLine.fill(1, mid, end)
      a0 = end
      continue
    }
    // 垂直模式 V(0), VR(1..3), VL(1..3)
    const a1 = Math.max(0, Math.min(width, b1 + mode))
    const start = a0 < 0 ? 0 : a0
    if (color === 1 && a1 > start) curLine.fill(1, start, a1)
    a0 = a1
    color = 1 - color
  }
  return a0 >= width ? 'ok' : 'err'
}

/**
 * 纯 TS 解码 CCITT Group 3 / Group 4 传真流并直接打包为标准 1-bit 灰度 PNG Buffer。
 */
export function decodeCcittFaxToPng(stream: Uint8Array, params: CcittDecodeParams): Buffer | null {
  const width = Math.floor(params.columns)
  const height = Math.floor(params.rows)
  if (width <= 0 || height <= 0 || width * height > MAX_PDF_IMAGE_PIXELS) return null

  const reader = new MsbBitReader(stream)
  const rowStride = (width + 7) >>> 3
  const scanlines = new Uint8Array(height * (1 + rowStride))
  let refLine = new Uint8Array(width)
  let curLine = new Uint8Array(width)

  // ISO 32000-1 §7.4.6：默认 BlackIs1=false（白游程=1白，黑游程=0黑）；/Decode [1 0] 翻转极性
  const invertPolarity = (params.blackIs1 === true) !== (params.invertDecode === true)
  const whiteBit = invertPolarity ? 0 : 1
  const blackBit = invertPolarity ? 1 : 0

  let decodedRows = 0
  for (let y = 0; y < height; y += 1) {
    if (params.encodedByteAlign === true && y > 0) {
      reader.alignByte()
    }
    if (reader.eof()) break

    let status: 'ok' | 'eof' | 'err'
    if (params.k < 0) {
      // Group 4 (ITU-T T.6) 纯 2D
      status = decodeCcitt2DLine(reader, refLine, curLine, width)
    } else if (params.k === 0) {
      // Group 3 1D (ITU-T T.4)
      reader.tryConsumeEol()
      if (reader.eof()) break
      status = decodeCcitt1DLine(reader, curLine, width)
    } else {
      // Group 3 2D 混合：每行 EOL 后跟 1 位模式标志（1=1D，0=2D）
      reader.tryConsumeEol()
      if (reader.eof()) break
      const tag = reader.readBit()
      if (tag < 0) break
      status = tag === 1
        ? decodeCcitt1DLine(reader, curLine, width)
        : decodeCcitt2DLine(reader, refLine, curLine, width)
    }

    if (status === 'eof') break
    if (status === 'err') {
      // 若已完整解码绝大多数行（例如尾行截断）允许优雅收尾，否则判定失败
      if (decodedRows < Math.max(1, Math.floor(height * 0.5))) return null
      break
    }

    const dstBase = y * (1 + rowStride)
    scanlines[dstBase] = 0 // PNG Filter None
    for (let x = 0; x < width; x += 1) {
      const bit = curLine[x] === 0 ? whiteBit : blackBit
      if (bit === 1) {
        scanlines[dstBase + 1 + (x >>> 3)] |= 0x80 >>> (x & 7)
      }
    }
    // 剩余未满 8 位的尾部补白位保持整洁
    decodedRows += 1
    const tmp = refLine
    refLine = curLine
    curLine = tmp
  }

  if (decodedRows === 0) return null
  // 若实际行数少于声明 rows（少见 EOFB 提前结束），按实际解码行数裁剪或补白，保持声明 height 比例正确
  if (decodedRows < height) {
    const fillByte = whiteBit === 1 ? 0xff : 0x00
    for (let y = decodedRows; y < height; y += 1) {
      const dstBase = y * (1 + rowStride)
      scanlines[dstBase] = 0
      scanlines.fill(fillByte, dstBase + 1, dstBase + 1 + rowStride)
    }
  }

  return encodePngBuffer({
    width,
    height,
    bitDepth: 1,
    colorType: 0,
    scanlines,
  })
}

/* ---------------- 辅助过滤器（ASCIIHex / ASCII85 / Flate / Predictor） ---------------- */

function decodeAsciiHex(raw: Uint8Array): Buffer {
  const out: number[] = []
  let hi = -1
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i]
    if (c === 0x3e) break // '>'
    let v = -1
    if (c >= 0x30 && c <= 0x39) v = c - 0x30
    else if (c >= 0x41 && c <= 0x46) v = c - 0x41 + 10
    else if (c >= 0x61 && c <= 0x66) v = c - 0x61 + 10
    if (v < 0) continue
    if (hi < 0) hi = v
    else {
      out.push((hi << 4) | v)
      hi = -1
    }
  }
  if (hi >= 0) out.push(hi << 4)
  return Buffer.from(out)
}

function decodeAscii85(raw: Uint8Array): Buffer | null {
  const out: number[] = []
  let tuple = 0
  let count = 0
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i]
    if (c <= 0x20) continue
    if (c === 0x7e && i + 1 < raw.length && raw[i + 1] === 0x3e) break // '~>'
    if (c === 0x7a) { // 'z'
      if (count !== 0) return null
      out.push(0, 0, 0, 0)
      continue
    }
    if (c < 0x21 || c > 0x75) return null
    tuple = tuple * 85 + (c - 33)
    count += 1
    if (count === 5) {
      out.push((tuple >>> 24) & 0xff, (tuple >>> 16) & 0xff, (tuple >>> 8) & 0xff, tuple & 0xff)
      tuple = 0
      count = 0
    }
  }
  if (count > 1) {
    for (let k = count; k < 5; k += 1) tuple = tuple * 85 + 84
    const bytes = [(tuple >>> 24) & 0xff, (tuple >>> 16) & 0xff, (tuple >>> 8) & 0xff, tuple & 0xff]
    for (let k = 0; k < count - 1; k += 1) out.push(bytes[k])
  }
  return Buffer.from(out)
}

function inflateBufferSafe(raw: Uint8Array): Buffer | null {
  try {
    return inflateSync(raw)
  } catch {
    try {
      return inflateRawSync(raw)
    } catch {
      let start = 0
      let end = raw.length
      while (start < end && (raw[start] === 0x0a || raw[start] === 0x0d || raw[start] === 0x20)) start += 1
      while (end > start && (raw[end - 1] === 0x0a || raw[end - 1] === 0x0d || raw[end - 1] === 0x20)) end -= 1
      if (start < end) {
        try { return inflateSync(raw.subarray(start, end)) } catch { /* ignore */ }
      }
      return null
    }
  }
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

function undoPdfPredictor(
  raw: Uint8Array,
  predictor: number,
  columns: number,
  colors: number,
  bpc: number,
  rows: number,
): Uint8Array | null {
  const bitsPerRow = columns * colors * bpc
  const rowBytes = (bitsPerRow + 7) >>> 3
  if (rowBytes <= 0) return null

  if (predictor === 2) {
    // TIFF Predictor 2（水平差分，仅 8-bit 最常见）
    if (bpc !== 8) return raw
    const out = new Uint8Array(rows * rowBytes)
    for (let y = 0; y < rows; y += 1) {
      const srcOff = y * rowBytes
      const dstOff = y * rowBytes
      if (srcOff + rowBytes > raw.length) break
      for (let x = 0; x < rowBytes; x += 1) {
        const left = x >= colors ? out[dstOff + x - colors] : 0
        out[dstOff + x] = (raw[srcOff + x] + left) & 0xff
      }
    }
    return out
  }

  if (predictor >= 10 && predictor <= 15) {
    const bpp = Math.max(1, (colors * bpc + 7) >>> 3)
    const srcStride = rowBytes + 1
    const out = new Uint8Array(rows * rowBytes)
    for (let y = 0; y < rows; y += 1) {
      const srcOff = y * srcStride
      if (srcOff + srcStride > raw.length) break
      const filterType = raw[srcOff]
      const dstOff = y * rowBytes
      const prevOff = (y - 1) * rowBytes
      for (let x = 0; x < rowBytes; x += 1) {
        const cur = raw[srcOff + 1 + x]
        const a = x >= bpp ? out[dstOff + x - bpp] : 0
        const b = y > 0 ? out[prevOff + x] : 0
        const c = (x >= bpp && y > 0) ? out[prevOff + x - bpp] : 0
        let val = cur
        if (filterType === 1) val = (cur + a) & 0xff
        else if (filterType === 2) val = (cur + b) & 0xff
        else if (filterType === 3) val = (cur + ((a + b) >>> 1)) & 0xff
        else if (filterType === 4) val = (cur + paeth(a, b, c)) & 0xff
        out[dstOff + x] = val
      }
    }
    return out
  }

  return raw
}

/* ---------------- PDF 图像字典解析 ---------------- */

function normalizeFilterName(raw: string): string {
  const s = raw.trim()
  if (s === 'Fl') return 'FlateDecode'
  if (s === 'DCT') return 'DCTDecode'
  if (s === 'CCF') return 'CCITTFaxDecode'
  if (s === 'A85') return 'ASCII85Decode'
  if (s === 'AHx') return 'ASCIIHexDecode'
  if (s === 'RL') return 'RunLengthDecode'
  if (s === 'LZW') return 'LZWDecode'
  return s
}

function parseFilterList(body: string, objs: ReadonlyMap<number, PdfIndirectObj>): string[] {
  const arrRef = /\/Filter\s+(\d+)\s+\d+\s+R\b/.exec(body)
  let src = body
  if (arrRef != null) {
    const refObj = objs.get(Number(arrRef[1]))
    if (refObj != null) src = `/Filter ${refObj.body}`
  }
  const arrMatch = /\/Filter\s*\[([\s\S]*?)\]/.exec(src)
  if (arrMatch != null) {
    const out: string[] = []
    const re = /\/([A-Za-z0-9]+)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(arrMatch[1])) != null) out.push(normalizeFilterName(m[1]))
    return out
  }
  const single = /\/Filter\s*\/([A-Za-z0-9]+)/.exec(src)
  return single != null ? [normalizeFilterName(single[1])] : []
}

function resolveIntField(body: string, key: string, objs: ReadonlyMap<number, PdfIndirectObj>): number | undefined {
  const direct = new RegExp(`/${key}\\s+([+-]?\\d+)(?!\\s+\\d+\\s+R)`).exec(body)
  if (direct != null) return Number(direct[1])
  const ref = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(body)
  if (ref != null) {
    const o = objs.get(Number(ref[1]))
    if (o != null) {
      const m = /^\s*([+-]?\d+)\s*$/.exec(o.body)
      if (m != null) return Number(m[1])
    }
  }
  return undefined
}

function resolveBoolField(body: string, key: string): boolean | undefined {
  const m = new RegExp(`/${key}\\s+(true|false)\\b`).exec(body)
  return m != null ? m[1] === 'true' : undefined
}

function extractDecodeParmsDict(
  body: string,
  objs: ReadonlyMap<number, PdfIndirectObj>,
  filterIndex = 0,
): string {
  const inline = extractPdfDictBlock(body, 'DecodeParms')
  if (inline !== '') return inline
  const dpRef = /\/DecodeParms\s+(\d+)\s+\d+\s+R\b/.exec(body)
  if (dpRef != null) {
    const refObj = objs.get(Number(dpRef[1]))
    if (refObj != null) return refObj.body
  }
  const arrMatch = /\/DecodeParms\s*\[([\s\S]*?)\]/.exec(body)
  if (arrMatch != null) {
    const inner = arrMatch[1]
    // 按顺序切分数组元素（<<...>>、N 0 R、null）
    const items: string[] = []
    let i = 0
    while (i < inner.length) {
      while (i < inner.length && inner[i] <= ' ') i += 1
      if (i >= inner.length) break
      if (inner[i] === '<' && inner[i + 1] === '<') {
        let depth = 0
        const start = i
        while (i + 1 < inner.length) {
          if (inner[i] === '<' && inner[i + 1] === '<') { depth += 1; i += 2; continue }
          if (inner[i] === '>' && inner[i + 1] === '>') {
            depth -= 1
            i += 2
            if (depth === 0) break
            continue
          }
          i += 1
        }
        items.push(inner.slice(start, i))
        continue
      }
      const refM = /^(\d+)\s+\d+\s+R\b/.exec(inner.slice(i))
      if (refM != null) {
        items.push(objs.get(Number(refM[1]))?.body ?? '')
        i += refM[0].length
        continue
      }
      const nullM = /^null\b/.exec(inner.slice(i))
      if (nullM != null) {
        items.push('')
        i += nullM[0].length
        continue
      }
      i += 1
    }
    return items[filterIndex] ?? items.find((x) => x !== '') ?? ''
  }
  return ''
}

function isDecodeInverted(body: string): boolean {
  const m = /\/Decode\s*\[\s*([+-]?(?:\d+\.?\d*|\.\d+))\s+([+-]?(?:\d+\.?\d*|\.\d+))/.exec(body)
  if (m == null) return false
  return Number(m[1]) > Number(m[2])
}

type ResolvedColorSpace =
  | { kind: 'gray'; colors: 1 }
  | { kind: 'rgb'; colors: 3 }
  | { kind: 'indexed'; colors: 1; palette: Uint8Array }
  | { kind: 'unsupported'; name: string }

function parsePdfLiteralBytesSimple(src: string, start: number): Uint8Array {
  const out: number[] = []
  let i = start + 1
  let depth = 1
  while (i < src.length && depth > 0) {
    const ch = src[i]
    if (ch === '\\') {
      i += 1
      if (i >= src.length) break
      const esc = src[i]
      if (esc === 'n') { out.push(0x0a); i += 1 }
      else if (esc === 'r') { out.push(0x0d); i += 1 }
      else if (esc === 't') { out.push(0x09); i += 1 }
      else if (esc === 'b') { out.push(0x08); i += 1 }
      else if (esc === 'f') { out.push(0x0c); i += 1 }
      else if (esc >= '0' && esc <= '7') {
        let oct = esc
        i += 1
        for (let k = 0; k < 2 && i < src.length && src[i] >= '0' && src[i] <= '7'; k += 1) {
          oct += src[i]
          i += 1
        }
        out.push(parseInt(oct, 8) & 0xff)
      } else {
        out.push(esc.charCodeAt(0) & 0xff)
        i += 1
      }
      continue
    }
    if (ch === '(') { depth += 1; out.push(0x28); i += 1; continue }
    if (ch === ')') {
      depth -= 1
      if (depth > 0) out.push(0x29)
      i += 1
      continue
    }
    out.push(src.charCodeAt(i) & 0xff)
    i += 1
  }
  return new Uint8Array(out)
}

function resolveColorSpace(body: string, objs: ReadonlyMap<number, PdfIndirectObj>): ResolvedColorSpace {
  const directName = /\/ColorSpace\s*\/([A-Za-z0-9]+)/.exec(body)
  if (directName != null) {
    const cs = directName[1]
    if (cs === 'DeviceGray' || cs === 'G' || cs === 'CalGray') return { kind: 'gray', colors: 1 }
    if (cs === 'DeviceRGB' || cs === 'RGB' || cs === 'CalRGB') return { kind: 'rgb', colors: 3 }
    return { kind: 'unsupported', name: cs }
  }

  let csExpr = ''
  const csRef = /\/ColorSpace\s+(\d+)\s+\d+\s+R\b/.exec(body)
  if (csRef != null) {
    csExpr = objs.get(Number(csRef[1]))?.body ?? ''
  } else {
    const arrIdx = body.search(/\/ColorSpace\s*\[/)
    if (arrIdx >= 0) {
      const open = body.indexOf('[', arrIdx)
      let depth = 0
      let i = open
      while (i < body.length) {
        if (body[i] === '[') depth += 1
        else if (body[i] === ']') {
          depth -= 1
          if (depth === 0) {
            csExpr = body.slice(open, i + 1)
            break
          }
        }
        i += 1
      }
    }
  }

  if (csExpr === '') return { kind: 'gray', colors: 1 }
  if (/\/(?:DeviceGray|CalGray)\b/.test(csExpr) && !/\/Indexed\b/.test(csExpr)) {
    return { kind: 'gray', colors: 1 }
  }
  if (/\/(?:DeviceRGB|CalRGB)\b/.test(csExpr) && !/\/Indexed\b/.test(csExpr)) {
    return { kind: 'rgb', colors: 3 }
  }
  const iccMatch = /\/ICCBased\s+(\d+)\s+\d+\s+R\b/.exec(csExpr)
  if (iccMatch != null) {
    const iccObj = objs.get(Number(iccMatch[1]))
    const nVal = iccObj != null ? resolveIntField(iccObj.body, 'N', objs) : undefined
    if (nVal === 1) return { kind: 'gray', colors: 1 }
    if (nVal === 3) return { kind: 'rgb', colors: 3 }
    return { kind: 'unsupported', name: `ICCBased(N=${nVal ?? '?'})` }
  }
  if (/\/Indexed\b/.test(csExpr)) {
    // [/Indexed /DeviceRGB hival <hex> | (lit) | N 0 R]
    const baseIsRgb = /\/(?:DeviceRGB|RGB|CalRGB)\b/.test(csExpr)
      || (() => {
        const subIcc = /\/ICCBased\s+(\d+)\s+\d+\s+R\b/.exec(csExpr)
        if (subIcc == null) return false
        const o = objs.get(Number(subIcc[1]))
        return o != null && resolveIntField(o.body, 'N', objs) === 3
      })()
    if (!baseIsRgb) return { kind: 'unsupported', name: 'Indexed(non-RGB)' }
    const hivalMatch = /\/Indexed[\s\S]{0,120}?\s(\d+)\s+([\s\S]+)\]$/.exec(csExpr.trim())
    if (hivalMatch != null) {
      const hival = Math.min(255, Math.max(0, Number(hivalMatch[1])))
      const lookupRaw = hivalMatch[2].trim()
      let paletteBytes: Uint8Array | null = null
      const lookupRef = /^(\d+)\s+\d+\s+R\b/.exec(lookupRaw)
      if (lookupRef != null) {
        const lObj = objs.get(Number(lookupRef[1]))
        const dec = lObj != null ? decodePdfStreamIfNeeded(lObj) : null
        if (dec != null) paletteBytes = dec
      } else if (lookupRaw.startsWith('<')) {
        const close = lookupRaw.indexOf('>')
        const hex = lookupRaw.slice(1, close >= 0 ? close : lookupRaw.length).replace(/\s+/g, '')
        const padded = hex.length % 2 === 1 ? hex + '0' : hex
        const arr = new Uint8Array(Math.floor(padded.length / 2))
        for (let i = 0; i < arr.length; i += 1) arr[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0
        paletteBytes = arr
      } else if (lookupRaw.startsWith('(')) {
        paletteBytes = parsePdfLiteralBytesSimple(lookupRaw, 0)
      }
      const needLen = (hival + 1) * 3
      if (paletteBytes != null && paletteBytes.length >= needLen) {
        return { kind: 'indexed', colors: 1, palette: paletteBytes.subarray(0, needLen) }
      }
    }
    return { kind: 'unsupported', name: 'Indexed' }
  }
  return { kind: 'unsupported', name: csExpr.slice(0, 40) }
}

function decodeRawOrFlatePayload(
  obj: PdfIndirectObj,
  filters: readonly string[],
  objs: ReadonlyMap<number, PdfIndirectObj>,
  width: number,
  height: number,
  colors: number,
  bpc: number,
): Uint8Array | null {
  if (obj.streamRaw == null) return null
  let cur: Uint8Array = obj.streamRaw
  for (let idx = 0; idx < filters.length; idx += 1) {
    const f = filters[idx]
    if (f === 'ASCIIHexDecode') {
      cur = decodeAsciiHex(cur)
    } else if (f === 'ASCII85Decode') {
      const dec = decodeAscii85(cur)
      if (dec == null) return null
      cur = dec
    } else if (f === 'FlateDecode') {
      const dec = inflateBufferSafe(cur)
      if (dec == null) return null
      const dp = extractDecodeParmsDict(obj.body, objs, idx)
      const predictor = dp !== '' ? (resolveIntField(dp, 'Predictor', objs) ?? 1) : 1
      if (predictor > 1) {
        const dpCols = resolveIntField(dp, 'Columns', objs) ?? width
        const dpColors = resolveIntField(dp, 'Colors', objs) ?? colors
        const dpBpc = resolveIntField(dp, 'BitsPerComponent', objs) ?? bpc
        const unpred = undoPdfPredictor(dec, predictor, dpCols, dpColors, dpBpc, height)
        if (unpred == null) return null
        cur = unpred
      } else {
        cur = dec
      }
    } else {
      return null
    }
  }
  return cur
}

function decodePdfImageXObject(
  imgObj: PdfIndirectObj,
  objs: ReadonlyMap<number, PdfIndirectObj>,
): { ok: true; ext: 'png' | 'jpg'; bytes: Buffer; widthPx: number; heightPx: number } | { ok: false; reason: string } {
  if (imgObj.streamRaw == null || imgObj.streamRaw.length === 0) {
    return { ok: false, reason: '图像对象缺少数据流' }
  }
  const width = resolveIntField(imgObj.body, 'Width', objs) ?? 0
  const height = resolveIntField(imgObj.body, 'Height', objs) ?? 0
  if (width <= 0 || height <= 0) {
    return { ok: false, reason: '图像对象缺少合法宽高' }
  }
  if (width * height > MAX_PDF_IMAGE_PIXELS) {
    return { ok: false, reason: `图像像素尺寸过大（${width}×${height}），超出安全上限` }
  }
  const filters = parseFilterList(imgObj.body, objs)

  // 1) JPEG（DCTDecode，含前缀 Flate/ASCII85/ASCIIHex 级联）
  const dctIdx = filters.indexOf('DCTDecode')
  if (dctIdx >= 0 && dctIdx === filters.length - 1) {
    let jpegBytes: Uint8Array = imgObj.streamRaw
    if (dctIdx > 0) {
      const pre = decodeRawOrFlatePayload(imgObj, filters.slice(0, dctIdx), objs, width, height, 3, 8)
      if (pre == null) return { ok: false, reason: `无法解包级联过滤器（${filters.join(' → ')}）` }
      jpegBytes = pre
    }
    // 跳过极少数前置空白，定位 JPEG SOI (FF D8)
    let soi = -1
    const probeLimit = Math.min(jpegBytes.length - 2, 32)
    for (let i = 0; i <= probeLimit; i += 1) {
      if (jpegBytes[i] === 0xff && jpegBytes[i + 1] === 0xd8) {
        soi = i
        break
      }
    }
    if (soi < 0) return { ok: false, reason: 'DCTDecode 流缺少 JPEG 文件头' }
    const buf = Buffer.from(jpegBytes.subarray(soi))
    const info = parseImageInfo(buf)
    if (info == null || info.ext !== 'jpeg') {
      return { ok: false, reason: 'DCTDecode 流不是合法 JPEG 图像' }
    }
    return {
      ok: true,
      ext: 'jpg',
      bytes: buf,
      widthPx: info.widthPx > 0 ? info.widthPx : width,
      heightPx: info.heightPx > 0 ? info.heightPx : height,
    }
  }

  // 2) CCITT Group 3 / Group 4 传真压缩（黑白扫描件最常见）
  const ccittIdx = filters.indexOf('CCITTFaxDecode')
  if (ccittIdx >= 0 && ccittIdx === filters.length - 1) {
    let ccittStream: Uint8Array = imgObj.streamRaw
    if (ccittIdx > 0) {
      const pre = decodeRawOrFlatePayload(imgObj, filters.slice(0, ccittIdx), objs, width, height, 1, 1)
      if (pre == null) return { ok: false, reason: `无法解包级联过滤器（${filters.join(' → ')}）` }
      ccittStream = pre
    }
    const dp = extractDecodeParmsDict(imgObj.body, objs, ccittIdx)
    const k = dp !== '' ? (resolveIntField(dp, 'K', objs) ?? 0) : 0
    const columns = dp !== '' ? (resolveIntField(dp, 'Columns', objs) ?? width) : width
    const rows = dp !== '' ? (resolveIntField(dp, 'Rows', objs) ?? height) : height
    const endOfLine = dp !== '' ? resolveBoolField(dp, 'EndOfLine') === true : false
    const encodedByteAlign = dp !== '' ? resolveBoolField(dp, 'EncodedByteAlign') === true : false
    const blackIs1 = dp !== '' ? resolveBoolField(dp, 'BlackIs1') === true : false
    const png = decodeCcittFaxToPng(ccittStream, {
      columns: columns > 0 ? columns : width,
      rows: rows > 0 ? rows : height,
      k,
      endOfLine,
      encodedByteAlign,
      blackIs1,
      invertDecode: isDecodeInverted(imgObj.body),
    })
    if (png == null) return { ok: false, reason: 'CCITTFaxDecode 位流解码失败' }
    return {
      ok: true,
      ext: 'png',
      bytes: png,
      widthPx: columns > 0 ? columns : width,
      heightPx: rows > 0 ? rows : height,
    }
  }

  // 3) FlateDecode 或无压缩原始位图
  const allFlateOrRaw = filters.every((f) => f === 'FlateDecode' || f === 'ASCIIHexDecode' || f === 'ASCII85Decode')
  if (!allFlateOrRaw) {
    return { ok: false, reason: `暂不支持的 PDF 图像编码过滤器：${filters.join(', ')}` }
  }

  const bpc = resolveIntField(imgObj.body, 'BitsPerComponent', objs) ?? 8
  if (bpc !== 1 && bpc !== 2 && bpc !== 4 && bpc !== 8) {
    return { ok: false, reason: `暂不支持的色深 BitsPerComponent=${bpc}` }
  }
  const cs = resolveColorSpace(imgObj.body, objs)
  if (cs.kind === 'unsupported') {
    return { ok: false, reason: `暂不支持的色彩空间：${cs.name}` }
  }
  if (cs.kind === 'rgb' && bpc !== 8) {
    return { ok: false, reason: `暂不支持 ${bpc}-bit RGB 原始位图` }
  }

  const rawPixels = decodeRawOrFlatePayload(imgObj, filters, objs, width, height, cs.colors, bpc)
  if (rawPixels == null) return { ok: false, reason: 'FlateDecode 图像流解压失败' }

  const rowBytes = ((width * cs.colors * bpc) + 7) >>> 3
  if (rawPixels.length < rowBytes * height) {
    return { ok: false, reason: '解压后的图像像素字节长度不足' }
  }

  // 可选：反色（/Decode [1 0]）
  const inverted = isDecodeInverted(imgObj.body)
  let pixelSrc = rawPixels
  if (inverted && (cs.kind === 'gray' || cs.kind === 'rgb')) {
    const copy = new Uint8Array(rowBytes * height)
    for (let i = 0; i < copy.length; i += 1) copy[i] = rawPixels[i] ^ 0xff
    pixelSrc = copy
  }

  // 可选：8-bit /SMask 透明通道合成（仅当 SMask 尺寸完全一致且为 8-bit 灰度）
  let smaskPixels: Uint8Array | null = null
  const smaskRef = /\/SMask\s+(\d+)\s+\d+\s+R\b/.exec(imgObj.body)
  if (smaskRef != null && bpc === 8 && (cs.kind === 'gray' || cs.kind === 'rgb')) {
    const smObj = objs.get(Number(smaskRef[1]))
    if (smObj != null) {
      const smW = resolveIntField(smObj.body, 'Width', objs) ?? 0
      const smH = resolveIntField(smObj.body, 'Height', objs) ?? 0
      const smBpc = resolveIntField(smObj.body, 'BitsPerComponent', objs) ?? 8
      const smFilters = parseFilterList(smObj.body, objs)
      if (smW === width && smH === height && smBpc === 8 && smFilters.every((f) => f === 'FlateDecode' || f === 'ASCIIHexDecode' || f === 'ASCII85Decode')) {
        const smRaw = decodeRawOrFlatePayload(smObj, smFilters, objs, width, height, 1, 8)
        if (smRaw != null && smRaw.length >= width * height) {
          smaskPixels = smRaw
        }
      }
    }
  }

  if (smaskPixels != null && cs.kind === 'rgb') {
    const outRowBytes = width * 4
    const scanlines = new Uint8Array(height * (1 + outRowBytes))
    for (let y = 0; y < height; y += 1) {
      const dstBase = y * (1 + outRowBytes)
      scanlines[dstBase] = 0
      for (let x = 0; x < width; x += 1) {
        const sIdx = (y * width + x) * 3
        const dIdx = dstBase + 1 + x * 4
        scanlines[dIdx] = pixelSrc[sIdx]
        scanlines[dIdx + 1] = pixelSrc[sIdx + 1]
        scanlines[dIdx + 2] = pixelSrc[sIdx + 2]
        scanlines[dIdx + 3] = smaskPixels[y * width + x]
      }
    }
    return {
      ok: true,
      ext: 'png',
      bytes: encodePngBuffer({ width, height, bitDepth: 8, colorType: 6, scanlines }),
      widthPx: width,
      heightPx: height,
    }
  }

  if (smaskPixels != null && cs.kind === 'gray') {
    const outRowBytes = width * 2
    const scanlines = new Uint8Array(height * (1 + outRowBytes))
    for (let y = 0; y < height; y += 1) {
      const dstBase = y * (1 + outRowBytes)
      scanlines[dstBase] = 0
      for (let x = 0; x < width; x += 1) {
        const idx = y * width + x
        const dIdx = dstBase + 1 + x * 2
        scanlines[dIdx] = pixelSrc[idx]
        scanlines[dIdx + 1] = smaskPixels[idx]
      }
    }
    return {
      ok: true,
      ext: 'png',
      bytes: encodePngBuffer({ width, height, bitDepth: 8, colorType: 4, scanlines }),
      widthPx: width,
      heightPx: height,
    }
  }

  const scanlines = new Uint8Array(height * (1 + rowBytes))
  for (let y = 0; y < height; y += 1) {
    const dstBase = y * (1 + rowBytes)
    scanlines[dstBase] = 0
    scanlines.set(pixelSrc.subarray(y * rowBytes, (y + 1) * rowBytes), dstBase + 1)
  }

  const colorType: 0 | 2 | 3 = cs.kind === 'rgb' ? 2 : (cs.kind === 'indexed' ? 3 : 0)
  const png = encodePngBuffer({
    width,
    height,
    bitDepth: bpc,
    colorType,
    scanlines,
    ...(cs.kind === 'indexed' ? { palette: cs.palette } : {}),
  })
  return { ok: true, ext: 'png', bytes: png, widthPx: width, heightPx: height }
}

/* ---------------- 页面级 XObject 图像收集 ---------------- */

function getPageRotate(pageObj: PdfIndirectObj, objs: ReadonlyMap<number, PdfIndirectObj>): number {
  let cur: PdfIndirectObj | undefined = pageObj
  const visited = new Set<number>()
  while (cur != null && !visited.has(cur.id)) {
    visited.add(cur.id)
    const rot = resolveIntField(cur.body, 'Rotate', objs)
    if (rot != null) {
      const norm = ((rot % 360) + 360) % 360
      if (norm === 90 || norm === 180 || norm === 270) return norm
      return 0
    }
    const parentRef = /\/Parent\s+(\d+)\s+\d+\s+R\b/.exec(cur.body)
    cur = parentRef != null ? objs.get(Number(parentRef[1])) : undefined
  }
  return 0
}

function parseXObjectMap(resDict: string, objs: ReadonlyMap<number, PdfIndirectObj>): Map<string, PdfIndirectObj> {
  const map = new Map<string, PdfIndirectObj>()
  if (resDict === '') return map
  let xDict = extractPdfDictBlock(resDict, 'XObject')
  if (xDict === '') {
    const xRef = /\/XObject\s+(\d+)\s+\d+\s+R\b/.exec(resDict)
    if (xRef != null) xDict = objs.get(Number(xRef[1]))?.body ?? ''
  }
  if (xDict !== '') {
    const re = /\/([A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R\b/g
    let m: RegExpExecArray | null
    while ((m = re.exec(xDict)) != null) {
      const xo = objs.get(Number(m[2]))
      if (xo != null) map.set(m[1], xo)
    }
  }
  return map
}

function collectPageImageObjects(
  pageObj: PdfIndirectObj,
  objs: ReadonlyMap<number, PdfIndirectObj>,
): PdfIndirectObj[] {
  const resDict = getPdfPageResourcesDict(pageObj, objs)
  const rootXObjs = parseXObjectMap(resDict, objs)

  // 收集本页被当作 /SMask 或 /Mask 引用的对象 ID，避免把遮罩单独当作页面图片导出
  const maskIds = new Set<number>()
  const recordMasks = (xo: PdfIndirectObj): void => {
    const sm = /\/SMask\s+(\d+)\s+\d+\s+R\b/.exec(xo.body)
    if (sm != null) maskIds.add(Number(sm[1]))
    const mk = /\/Mask\s+(\d+)\s+\d+\s+R\b/.exec(xo.body)
    if (mk != null) maskIds.add(Number(mk[1]))
  }
  for (const xo of rootXObjs.values()) recordMasks(xo)

  const ordered: PdfIndirectObj[] = []
  const seenImg = new Set<number>()
  const visitedForms = new Set<number>()

  const pushImage = (xo: PdfIndirectObj): void => {
    if (seenImg.has(xo.id) || maskIds.has(xo.id)) return
    if (/\/ImageMask\s+true\b/.test(xo.body)) return
    const w = resolveIntField(xo.body, 'Width', objs) ?? 0
    const h = resolveIntField(xo.body, 'Height', objs) ?? 0
    if (w <= 0 || h <= 0 || (w === 1 && h === 1)) return
    seenImg.add(xo.id)
    ordered.push(xo)
  }

  const walkStream = (contentStr: string, xMap: ReadonlyMap<string, PdfIndirectObj>, depth: number): void => {
    const doRe = /\/([A-Za-z0-9_+.-]+)\s+Do\b/g
    let m: RegExpExecArray | null
    while ((m = doRe.exec(contentStr)) != null) {
      const xo = xMap.get(m[1])
      if (xo == null) continue
      if (/\/Subtype\s*\/Image\b/.test(xo.body)) {
        pushImage(xo)
      } else if (/\/Subtype\s*\/Form\b/.test(xo.body) && depth < 4 && !visitedForms.has(xo.id)) {
        visitedForms.add(xo.id)
        const formRes = extractPdfDictBlock(xo.body, 'Resources') || (() => {
          const r = /\/Resources\s+(\d+)\s+\d+\s+R\b/.exec(xo.body)
          return r != null ? (objs.get(Number(r[1]))?.body ?? '') : ''
        })()
        const subXObjs = formRes !== '' ? parseXObjectMap(formRes, objs) : xMap
        for (const sub of subXObjs.values()) recordMasks(sub)
        const dec = decodePdfStreamIfNeeded(xo)
        if (dec != null) {
          walkStream(dec.toString('latin1'), subXObjs, depth + 1)
        } else {
          for (const sub of subXObjs.values()) {
            if (/\/Subtype\s*\/Image\b/.test(sub.body)) pushImage(sub)
          }
        }
      }
    }
  }

  // 按 /Contents 中 `Do` 的绘制顺序收集
  const contentIds: number[] = []
  const singleRef = /\/Contents\s+(\d+)\s+\d+\s+R\b/.exec(pageObj.body)
  if (singleRef != null) {
    contentIds.push(Number(singleRef[1]))
  } else {
    const arrMatch = /\/Contents\s*\[([\s\S]*?)\]/.exec(pageObj.body)
    if (arrMatch != null) {
      const refRe = /(\d+)\s+\d+\s+R\b/g
      let rm: RegExpExecArray | null
      while ((rm = refRe.exec(arrMatch[1])) != null) contentIds.push(Number(rm[1]))
    }
  }
  for (const cid of contentIds) {
    const cObj = objs.get(cid)
    const dec = cObj != null ? decodePdfStreamIfNeeded(cObj) : null
    if (dec != null) walkStream(dec.toString('latin1'), rootXObjs, 0)
  }

  // 兜底：若内容流压缩方式特殊或未命中 Do，则按页面 XObject 字典顺序收集全部图像
  if (ordered.length === 0) {
    for (const xo of rootXObjs.values()) {
      if (/\/Subtype\s*\/Image\b/.test(xo.body)) pushImage(xo)
    }
  }

  return ordered
}

function validatePdfHeader(buf: Buffer, maxBytes: number): string | null {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return 'PDF 文件是空的'
  if (buf.length > maxBytes) {
    return `PDF 文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限（当前 ${buf.length} 字节）`
  }
  const head = buf.subarray(0, Math.min(buf.length, 1024)).toString('latin1')
  if (!head.includes('%PDF-')) return '该文件不是合法的 PDF（文件头缺少 %PDF- 标识）'
  const tail = buf.subarray(Math.max(0, buf.length - 4096)).toString('latin1')
  if (/\/Encrypt\s+(?:\d+\s+\d+\s+R|<<)/.test(tail)) {
    return '该 PDF 文件已设置加密保护，无法直接提取页面图片；请先解除密码保护后重试'
  }
  return null
}

function isFilterChainSupported(filters: readonly string[]): { ok: true } | { ok: false; unsupported: string } {
  if (filters.length === 0) return { ok: true }
  const preOk = (f: string) => f === 'FlateDecode' || f === 'ASCIIHexDecode' || f === 'ASCII85Decode'
  const last = filters[filters.length - 1]
  if (last === 'DCTDecode' || last === 'CCITTFaxDecode') {
    for (let i = 0; i < filters.length - 1; i += 1) {
      if (!preOk(filters[i])) return { ok: false, unsupported: filters[i] }
    }
    return { ok: true }
  }
  for (const f of filters) {
    if (!preOk(f)) return { ok: false, unsupported: f }
  }
  return { ok: true }
}

/* ---------------- 公开探测与提取 API ---------------- */

/** 轻量只读探测 PDF 每页内嵌图像清单与可提取性（不解码像素，毫秒级） */
export function inspectPdfImagesFromBuffer(
  buf: Buffer,
  opts?: { maxBytes?: number },
): InspectPdfImagesResult | InspectPdfImagesFailure {
  const maxBytes = typeof opts?.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : MAX_PDF_BYTES
  const headerErr = validatePdfHeader(buf, maxBytes)
  if (headerErr != null) return { ok: false, error: headerErr }

  const objs = parsePdfIndirectObjects(buf)
  if (objs.size === 0) return { ok: false, error: '未能从该 PDF 解析出有效对象，文件可能已损坏' }

  const pageIds = collectOrderedPdfPageIds(objs)
  const images: PdfPageImageSummary[] = []
  const unsupportedSet = new Set<string>()
  let extractableCount = 0

  for (let pIdx = 0; pIdx < pageIds.length; pIdx += 1) {
    const pageObj = objs.get(pageIds[pIdx])
    if (pageObj == null) continue
    const imgObjs = collectPageImageObjects(pageObj, objs)
    for (const xo of imgObjs) {
      const width = resolveIntField(xo.body, 'Width', objs) ?? 0
      const height = resolveIntField(xo.body, 'Height', objs) ?? 0
      const filters = parseFilterList(xo.body, objs)
      const sup = isFilterChainSupported(filters)
      let extractable = sup.ok && width > 0 && height > 0 && width * height <= MAX_PDF_IMAGE_PIXELS
      let reason: string | undefined
      if (!sup.ok) {
        unsupportedSet.add(sup.unsupported)
        reason = `暂不支持 ${sup.unsupported} 编码`
      } else if (width * height > MAX_PDF_IMAGE_PIXELS) {
        extractable = false
        reason = `像素尺寸过大（${width}×${height}）`
      }
      if (extractable) extractableCount += 1
      images.push({
        page: pIdx + 1,
        objId: xo.id,
        width,
        height,
        filters,
        extractable,
        ...(reason != null ? { reason } : {}),
      })
    }
  }

  return {
    ok: true,
    pageCount: pageIds.length,
    totalImages: images.length,
    extractableCount,
    unsupportedFilters: [...unsupportedSet],
    images,
  }
}

export function inspectPdfImagesFromFile(
  filePath: string,
  opts?: { maxBytes?: number },
): InspectPdfImagesResult | InspectPdfImagesFailure {
  const maxBytes = typeof opts?.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : MAX_PDF_BYTES
  try {
    if (!existsSync(filePath)) return { ok: false, error: '文件不存在：' + filePath }
    const st = statSync(filePath)
    if (!st.isFile() || st.size <= 0) return { ok: false, error: 'PDF 文件无效或为空' }
    if (st.size > maxBytes) {
      return { ok: false, error: `PDF 文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限` }
    }
    return inspectPdfImagesFromBuffer(readFileSync(filePath), { maxBytes })
  } catch (e) {
    return { ok: false, error: '读取 PDF 文件失败：' + (e instanceof Error ? e.message : String(e)) }
  }
}

/** 从 PDF Buffer 按页提取全部可解码内嵌图像为标准 PNG / JPG Buffer */
export function extractPdfImagesFromBuffer(buf: Buffer, opts?: ExtractPdfImagesOpts): ExtractPdfImagesResult {
  const maxBytes = typeof opts?.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : MAX_PDF_BYTES
  const maxPages = typeof opts?.maxPages === 'number' && opts.maxPages > 0
    ? Math.min(MAX_PDF_EXTRACT_PAGES, Math.floor(opts.maxPages))
    : MAX_PDF_EXTRACT_PAGES

  const headerErr = validatePdfHeader(buf, maxBytes)
  if (headerErr != null) return { ok: false, error: headerErr }

  const objs = parsePdfIndirectObjects(buf)
  if (objs.size === 0) return { ok: false, error: '未能从该 PDF 解析出有效对象，文件可能已损坏' }

  const pageIds = collectOrderedPdfPageIds(objs)
  if (pageIds.length === 0) return { ok: false, error: '未能从该 PDF 解析出任何页面' }

  let targetPages: number[]
  if (Array.isArray(opts?.pages) && opts!.pages.length > 0) {
    const uniq = new Set<number>()
    for (const raw of opts!.pages) {
      const n = Math.floor(Number(raw))
      if (Number.isFinite(n) && n >= 1 && n <= pageIds.length) uniq.add(n)
    }
    targetPages = [...uniq].sort((a, b) => a - b)
    if (targetPages.length === 0) {
      return { ok: false, error: `请求的页码超出该 PDF 总页数范围（共 ${pageIds.length} 页）` }
    }
  } else {
    targetPages = pageIds.map((_, i) => i + 1)
  }

  const warnings: string[] = []
  if (targetPages.length > maxPages) {
    warnings.push(`该 PDF 共 ${targetPages.length} 页，单次提取上限为 ${maxPages} 页，已截断前 ${maxPages} 页（可传 pages 参数分批提取其余页）`)
    targetPages = targetPages.slice(0, maxPages)
  }

  const images: ExtractedPdfImage[] = []
  const skipped: SkippedPdfImage[] = []

  for (const pageNo of targetPages) {
    const pageObj = objs.get(pageIds[pageNo - 1])
    if (pageObj == null) continue
    const rotate = getPageRotate(pageObj, objs)
    const imgObjs = collectPageImageObjects(pageObj, objs)
    let pageImgIndex = 0
    for (const xo of imgObjs) {
      const decoded = decodePdfImageXObject(xo, objs)
      if (!decoded.ok) {
        skipped.push({
          page: pageNo,
          objId: xo.id,
          filters: parseFilterList(xo.body, objs),
          reason: decoded.reason,
        })
        continue
      }
      pageImgIndex += 1
      const sha1 = createHash('sha1').update(decoded.bytes).digest('hex')
      images.push({
        page: pageNo,
        pageIndex: pageImgIndex,
        objId: xo.id,
        ext: decoded.ext,
        widthPx: decoded.widthPx,
        heightPx: decoded.heightPx,
        rotate,
        bytes: decoded.bytes,
        sha1,
      })
    }
  }

  if (images.length === 0) {
    const reasonSummary = skipped.length > 0
      ? `（跳过 ${skipped.length} 张：${[...new Set(skipped.map((s) => s.reason))].slice(0, 3).join('；')}）`
      : '（该 PDF 页面不包含可提取的位图图像对象，可能是纯文字或纯矢量绘图 PDF）'
    return {
      ok: false,
      error: `未能从该 PDF 提取出可用页面图片${reasonSummary}；请改用页面截图（PNG/JPG）后上传`,
    }
  }

  if (skipped.length > 0) {
    warnings.push(`有 ${skipped.length} 张内嵌图像因编码不受支持已跳过：${[...new Set(skipped.map((s) => s.reason))].slice(0, 3).join('；')}`)
  }

  return {
    ok: true,
    pageCount: pageIds.length,
    images,
    skipped,
    warnings,
  }
}

export function extractPdfImagesFromFile(filePath: string, opts?: ExtractPdfImagesOpts): ExtractPdfImagesResult {
  const maxBytes = typeof opts?.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : MAX_PDF_BYTES
  try {
    if (!existsSync(filePath)) return { ok: false, error: 'PDF 文件不存在：' + filePath }
    const st = statSync(filePath)
    if (!st.isFile() || st.size <= 0) return { ok: false, error: 'PDF 文件无效或为空' }
    if (st.size > maxBytes) {
      return { ok: false, error: `PDF 文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限` }
    }
    return extractPdfImagesFromBuffer(readFileSync(filePath), opts)
  } catch (e) {
    return { ok: false, error: '读取 PDF 文件失败：' + (e instanceof Error ? e.message : String(e)) }
  }
}

function sanitizePdfMediaStem(rawName: string): string {
  const base = basename(String(rawName ?? '').replace(/\\/g, '/').trim())
  const stem = base.replace(/\.pdf$/i, '')
  const cleaned = stem
    .replace(/\s+/g, '_')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 60)
  return cleaned !== '' ? cleaned : 'pdf_page'
}

function sha1OfExistingFile(abs: string): string | null {
  if (!existsSync(abs)) return null
  try {
    if (!statSync(abs).isFile()) return null
    return createHash('sha1').update(readFileSync(abs)).digest('hex')
  } catch {
    return null
  }
}

/**
 * 确定性提取 PDF 页面图片并落盘到 `<project>/_源/媒体/`（支持 `dryRun: true` 零写盘预演，确保预演与确认后落盘路径 100% 一致）。
 */
export function extractPdfImagesToProject(opts: {
  projectDir: string
  pdfBuffer: Buffer
  sourceName: string
  pages?: readonly number[]
  maxPages?: number
  pageBreakBetweenPages?: boolean
  dryRun?: boolean
}): ExtractPdfToProjectResult {
  const extracted = extractPdfImagesFromBuffer(opts.pdfBuffer, {
    pages: opts.pages,
    maxPages: opts.maxPages,
  })
  if (!extracted.ok) return extracted

  const stem = sanitizePdfMediaStem(opts.sourceName)
  const mediaDir = resolvePath(join(opts.projectDir, '_源', '媒体'))
  const countByPage = new Map<number, number>()
  for (const img of extracted.images) {
    countByPage.set(img.page, (countByPage.get(img.page) ?? 0) + 1)
  }

  const plannedShaByAbs = new Map<string, string>()
  const saved: SavedPdfImageEntry[] = []

  for (const img of extracted.images) {
    const multiInPage = (countByPage.get(img.page) ?? 1) > 1
    const baseName = multiInPage
      ? `${stem}_p${img.page}_${img.pageIndex}.${img.ext}`
      : `${stem}_p${img.page}.${img.ext}`
    let fileName = baseName
    let absPath = resolvePath(join(mediaDir, fileName))

    const existingSha = plannedShaByAbs.get(absPath) ?? sha1OfExistingFile(absPath)
    let reused = false
    if (existingSha === img.sha1) {
      reused = true
    } else if (existingSha != null) {
      fileName = multiInPage
        ? `${stem}_p${img.page}_${img.pageIndex}-${img.sha1.slice(0, 8)}.${img.ext}`
        : `${stem}_p${img.page}-${img.sha1.slice(0, 8)}.${img.ext}`
      absPath = resolvePath(join(mediaDir, fileName))
      const secondSha = plannedShaByAbs.get(absPath) ?? sha1OfExistingFile(absPath)
      if (secondSha === img.sha1) reused = true
    }

    const relPath = `_源/媒体/${fileName}`
    plannedShaByAbs.set(absPath, img.sha1)
    if (opts.dryRun !== true && !reused) {
      mkdirSync(mediaDir, { recursive: true })
      writeFileAtomic(absPath, img.bytes)
    }

    saved.push({
      page: img.page,
      pageIndex: img.pageIndex,
      relPath,
      absPath,
      ext: img.ext,
      widthPx: img.widthPx,
      heightPx: img.heightPx,
      rotate: img.rotate,
      bytes: img.bytes.length,
      sha1: img.sha1,
      reused,
    })
  }

  // 生成标准 Markdown 片段（相邻不同页默认以 <!-- pagebreak --> 分页）
  const usePageBreak = opts.pageBreakBetweenPages !== false
  const mdParts: string[] = []
  for (let i = 0; i < saved.length; i += 1) {
    const cur = saved[i]
    if (i > 0 && usePageBreak && cur.page !== saved[i - 1].page) {
      mdParts.push('<!-- pagebreak -->')
    }
    const rotPrefix = cur.rotate !== 0 ? `<!-- fmt: rotate=${cur.rotate} -->\n` : ''
    mdParts.push(`${rotPrefix}![](${cur.relPath})`)
  }

  return {
    ok: true,
    pageCount: extracted.pageCount,
    saved,
    skipped: extracted.skipped,
    warnings: extracted.warnings,
    markdown: mdParts.join('\n\n'),
  }
}
