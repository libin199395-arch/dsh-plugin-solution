/**
 * 纯 Node/TS 零外部依赖 ZIP 打包与解包模块（M6）。
 *
 * 特点：
 *  - 仅使用 Node 内置 `node:zlib`（`deflateRawSync` / `inflateRawSync`），零第三方包；
 *  - 完整支持 UTF-8 文件名（GPB bit 11 = 0x0800）、CRC32 校验、STORE(0) 与 DEFLATE(8)；
 *  - 解包自动拦截路径穿越（`..`、盘符、前导 `/`）与重复覆盖风险，安全落盘。
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib'

export interface ZipEntryInput {
  name: string
  data: Uint8Array | Buffer | string
  /** 可选修改时间（默认当前时间，写入合法 DOS 日期时间，避免 PowerPoint/Office 修复警告） */
  mtime?: Date
}

export interface BuildZipOptions {
  /** 可选自定义 raw DEFLATE 压缩函数（默认使用 `node:zlib` 的 `deflateRawSync`） */
  compress?: (data: Uint8Array) => Uint8Array
  /** 可选默认修改时间（当条目未单独指定 `mtime` 时生效；默认当前时间） */
  defaultMtime?: Date
}

export const DEFAULT_ZIP_MAX_ENTRY_BYTES = 256 * 1024 * 1024
export const DEFAULT_ZIP_MAX_TOTAL_BYTES = 512 * 1024 * 1024

export interface ZipParseOptions {
  /** 单条目最大解压字节数（默认 256MB） */
  maxEntryBytes?: number
  /** 单包累计最大解压字节数（默认 512MB） */
  maxTotalBytes?: number
  /** 是否校验条目 CRC32（默认 true） */
  verifyCrc32?: boolean
}

export interface RawZipEntryHandle {
  /** 规范化小写条目路径（正斜杠、去除前导 `/`） */
  readonly normName: string
  /** 原始 UTF-8 条目路径 */
  readonly rawName: string
  /** 压缩方式（0=STORE, 8=DEFLATE） */
  readonly method: number
  /** 中央目录声明的压缩后字节数 */
  readonly compSize: number
  /** 中央目录声明的未压缩字节数 */
  readonly uncompSize: number
  /** 按安全上限与 CRC32 校验按需解压该条目；超限/损坏/不支持方式时返回 null */
  readBuffer: () => Buffer | null
}

export interface TransformZipResult {
  /** 是否有任意条目被回调替换 */
  changed: boolean
  /** 存在替换时为重打包后的 ZIP Buffer；未改动时为 null（避免无谓复制大文件） */
  buffer: Buffer | null
}

function toDosDateTime(input?: Date): { dosTime: number; dosDate: number } {
  const d = input != null && Number.isFinite(input.getTime()) ? input : new Date()
  const year = Math.min(2107, Math.max(1980, d.getFullYear()))
  const month = Math.min(12, Math.max(1, d.getMonth() + 1))
  const day = Math.min(31, Math.max(1, d.getDate()))
  const hours = Math.min(23, Math.max(0, d.getHours()))
  const minutes = Math.min(59, Math.max(0, d.getMinutes()))
  const seconds = Math.min(59, Math.max(0, d.getSeconds()))
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f)
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f)
  return { dosTime, dosDate }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    t[i] = c >>> 0
  }
  return t
})()

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

/** 规范化并校验 ZIP 内部相对路径，防止路径穿越 */
export function normalizeZipEntryName(raw: string): string {
  const s = String(raw ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
  if (s === '' || s.endsWith('/')) return ''
  if (/^[A-Za-z]:/.test(s)) throw new Error('ZIP 条目包含非法盘符路径：' + raw)
  const parts = s.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error('ZIP 条目包含非法相对路径：' + raw)
  }
  return parts.join('/')
}

/** 将若干文件打包为标准 ZIP Buffer */
export function buildZip(entries: readonly ZipEntryInput[], opts?: BuildZipOptions): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  const defaultNow = opts?.defaultMtime ?? new Date()
  const compressFn = opts?.compress

  for (const item of entries) {
    const name = normalizeZipEntryName(item.name)
    if (name === '') continue
    const nameBuf = Buffer.from(name, 'utf8')
    const rawBuf = typeof item.data === 'string'
      ? Buffer.from(item.data, 'utf8')
      : Buffer.from(item.data.buffer, item.data.byteOffset, item.data.byteLength)
    const crc = crc32(rawBuf)
    let deflated: Buffer
    if (rawBuf.length === 0) {
      deflated = rawBuf
    } else if (compressFn != null) {
      const custom = compressFn(rawBuf)
      deflated = Buffer.isBuffer(custom)
        ? custom
        : Buffer.from(custom.buffer, custom.byteOffset, custom.byteLength)
    } else {
      deflated = deflateRawSync(rawBuf)
    }
    const useDeflate = deflated.length < rawBuf.length
    const method = useDeflate ? 8 : 0
    const compBuf = useDeflate ? deflated : rawBuf
    const { dosTime, dosDate } = toDosDateTime(item.mtime ?? defaultNow)

    // Local file header (30 bytes)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4) // version needed
    lh.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
    lh.writeUInt16LE(method, 8)
    lh.writeUInt16LE(dosTime, 10) // mod time (valid DOS time)
    lh.writeUInt16LE(dosDate, 12) // mod date (valid DOS date)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(compBuf.length, 18)
    lh.writeUInt32LE(rawBuf.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    lh.writeUInt16LE(0, 28) // extra length
    localParts.push(lh, nameBuf, compBuf)

    // Central directory header (46 bytes)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4) // version made by
    ch.writeUInt16LE(20, 6) // version needed
    ch.writeUInt16LE(0x0800, 8) // UTF-8 flag
    ch.writeUInt16LE(method, 10)
    ch.writeUInt16LE(dosTime, 12)
    ch.writeUInt16LE(dosDate, 14)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(compBuf.length, 20)
    ch.writeUInt32LE(rawBuf.length, 24)
    ch.writeUInt16LE(nameBuf.length, 28)
    ch.writeUInt16LE(0, 30) // extra len
    ch.writeUInt16LE(0, 32) // comment len
    ch.writeUInt16LE(0, 34) // disk number
    ch.writeUInt16LE(0, 36) // internal attrs
    ch.writeUInt32LE(0, 38) // external attrs
    ch.writeUInt32LE(offset, 42)
    centralParts.push(ch, nameBuf)

    offset += 30 + nameBuf.length + compBuf.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(centralParts.length / 2, 8)
  eocd.writeUInt16LE(centralParts.length / 2, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

interface ResolvedZipLimits {
  maxEntryBytes: number
  maxTotalBytes: number
  verifyCrc32: boolean
}

function resolveZipLimits(opts?: ZipParseOptions): ResolvedZipLimits {
  const maxEntryBytes = opts?.maxEntryBytes != null && Number.isFinite(opts.maxEntryBytes) && opts.maxEntryBytes > 0
    ? Math.trunc(opts.maxEntryBytes)
    : DEFAULT_ZIP_MAX_ENTRY_BYTES
  const maxTotalBytes = opts?.maxTotalBytes != null && Number.isFinite(opts.maxTotalBytes) && opts.maxTotalBytes > 0
    ? Math.trunc(opts.maxTotalBytes)
    : DEFAULT_ZIP_MAX_TOTAL_BYTES
  return {
    maxEntryBytes,
    maxTotalBytes,
    verifyCrc32: opts?.verifyCrc32 !== false,
  }
}

function isMaxOutputLengthError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null
  const code = typeof e?.code === 'string' ? e.code : ''
  const msg = typeof e?.message === 'string' ? e.message : ''
  return code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|Cannot create a Buffer larger than/i.test(msg)
}

function extractEntrySafely(
  compSlice: Buffer,
  method: number,
  expectedCrc: number,
  uncompSize: number,
  safeName: string,
  maxEntryBytes: number,
  remainingTotalBytes: number,
  verifyCrc32: boolean,
): Buffer {
  const entryLimit = Math.min(maxEntryBytes, remainingTotalBytes)
  if (entryLimit < 0) {
    throw new Error('ZIP 解压体积超过安全上限：' + safeName)
  }
  let entryBuf: Buffer
  if (method === 0) {
    if (compSlice.length > maxEntryBytes || compSlice.length > remainingTotalBytes) {
      throw new Error('ZIP 解压体积超过安全上限：' + safeName)
    }
    entryBuf = Buffer.from(compSlice)
  } else if (method === 8) {
    if (uncompSize > maxEntryBytes || uncompSize > remainingTotalBytes) {
      throw new Error('ZIP 解压体积超过安全上限：' + safeName)
    }
    try {
      entryBuf = inflateRawSync(compSlice, { maxOutputLength: Math.max(1, entryLimit) })
    } catch (err) {
      if (isMaxOutputLengthError(err)) {
        throw new Error('ZIP 解压体积超过安全上限：' + safeName)
      }
      throw err
    }
    if (entryBuf.length > maxEntryBytes || entryBuf.length > remainingTotalBytes) {
      throw new Error('ZIP 解压体积超过安全上限：' + safeName)
    }
  } else {
    throw new Error(`不支持的 ZIP 压缩方式 (${method})：${safeName}`)
  }
  if (verifyCrc32 && crc32(entryBuf) !== expectedCrc) {
    throw new Error('ZIP 条目 CRC32 校验失败（文件已损坏）：' + safeName)
  }
  return entryBuf
}

/** 选择性解析标准 ZIP Buffer，仅解压满足 filter 的条目，返回 `规范化相对路径 → 原始字节 Buffer` 映射 */
export function parseZipSelected(
  input: Uint8Array | Buffer,
  filter?: (safeName: string) => boolean,
  opts?: ZipParseOptions,
): Map<string, Buffer> {
  const buf = Buffer.isBuffer(input)
    ? input
    : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  if (buf.length < 22) throw new Error('ZIP 文件过小或已损坏')

  const { maxEntryBytes, maxTotalBytes, verifyCrc32 } = resolveZipLimits(opts)

  // 从末尾反查 End of Central Directory (0x06054b50)
  const minPos = Math.max(0, buf.length - 65557)
  let eocdPos = -1
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i
      break
    }
  }
  if (eocdPos < 0) throw new Error('找不到 ZIP 中央目录结尾标记（EOCD）')

  const totalEntries = buf.readUInt16LE(eocdPos + 10)
  const cdOffset = buf.readUInt32LE(eocdPos + 16)
  const out = new Map<string, Buffer>()
  let pos = cdOffset
  let totalExtractedBytes = 0

  for (let i = 0; i < totalEntries; i += 1) {
    const posBeforeAdvance = pos
    if (posBeforeAdvance + 46 > buf.length || buf.readUInt32LE(posBeforeAdvance) !== 0x02014b50) {
      throw new Error('ZIP 中央目录记录损坏')
    }
    const method = buf.readUInt16LE(posBeforeAdvance + 10)
    const expectedCrc = buf.readUInt32LE(posBeforeAdvance + 16)
    const compSize = buf.readUInt32LE(posBeforeAdvance + 20)
    const uncompSize = buf.readUInt32LE(posBeforeAdvance + 24)
    const nameLen = buf.readUInt16LE(posBeforeAdvance + 28)
    const extraLen = buf.readUInt16LE(posBeforeAdvance + 30)
    const commentLen = buf.readUInt16LE(posBeforeAdvance + 32)
    const localOffset = buf.readUInt32LE(posBeforeAdvance + 42)
    if (posBeforeAdvance + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw new Error('ZIP 中央目录记录被截断')
    }
    const rawName = buf.subarray(posBeforeAdvance + 46, posBeforeAdvance + 46 + nameLen).toString('utf8')
    pos = posBeforeAdvance + 46 + nameLen + extraLen + commentLen

    if (rawName.endsWith('/')) continue
    const safeName = normalizeZipEntryName(rawName)
    if (safeName === '') continue
    if (filter != null && !filter(safeName)) continue

    if (localOffset + 30 > buf.length) {
      throw new Error('ZIP 数据区被截断：' + safeName)
    }
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('ZIP 本地文件头损坏：' + safeName)
    }
    const lhNameLen = buf.readUInt16LE(localOffset + 26)
    const lhExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + lhNameLen + lhExtraLen
    if (dataStart > buf.length || dataStart + compSize > buf.length) {
      throw new Error('ZIP 数据区被截断：' + safeName)
    }
    const compSlice = buf.subarray(dataStart, dataStart + compSize)
    const entryBuf = extractEntrySafely(
      compSlice,
      method,
      expectedCrc,
      uncompSize,
      safeName,
      maxEntryBytes,
      maxTotalBytes - totalExtractedBytes,
      verifyCrc32,
    )
    totalExtractedBytes += entryBuf.length
    if (totalExtractedBytes > maxTotalBytes) {
      throw new Error('ZIP 解压体积超过安全上限：' + safeName)
    }
    out.set(safeName, entryBuf)
  }
  return out
}

/** 解析标准 ZIP Buffer，返回 `规范化相对路径 → 原始字节 Buffer` 映射 */
export function parseZip(input: Uint8Array | Buffer, opts?: ZipParseOptions): Map<string, Buffer> {
  return parseZipSelected(input, undefined, opts)
}

interface RawZipEntryRecord {
  versionMadeBy: number
  versionNeeded: number
  flags: number
  method: number
  modTime: number
  modDate: number
  crc32: number
  compSize: number
  uncompSize: number
  nameBuf: Buffer
  cdExtraBuf: Buffer
  commentBuf: Buffer
  diskStart: number
  internalAttr: number
  externalAttr: number
  localExtraBuf: Buffer
  compData: Buffer
  rawName: string
  normName: string
}

function buildZipFromRawRecords(entries: readonly RawZipEntryRecord[]): Buffer {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let offset = 0

  for (const e of entries) {
    // 统一清除 data descriptor 位（0x08），因我们直接把精确 crc32/compSize/uncompSize 写入本地头与中央目录
    const flags = e.flags & ~0x08
    const lfh = Buffer.allocUnsafe(30)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(e.versionNeeded, 4)
    lfh.writeUInt16LE(flags, 6)
    lfh.writeUInt16LE(e.method, 8)
    lfh.writeUInt16LE(e.modTime, 10)
    lfh.writeUInt16LE(e.modDate, 12)
    lfh.writeUInt32LE(e.crc32, 14)
    lfh.writeUInt32LE(e.compSize, 18)
    lfh.writeUInt32LE(e.uncompSize, 22)
    lfh.writeUInt16LE(e.nameBuf.length, 26)
    lfh.writeUInt16LE(e.localExtraBuf.length, 28)
    localParts.push(lfh, e.nameBuf, e.localExtraBuf, e.compData)

    const cdh = Buffer.allocUnsafe(46)
    cdh.writeUInt32LE(0x02014b50, 0)
    cdh.writeUInt16LE(e.versionMadeBy, 4)
    cdh.writeUInt16LE(e.versionNeeded, 6)
    cdh.writeUInt16LE(flags, 8)
    cdh.writeUInt16LE(e.method, 10)
    cdh.writeUInt16LE(e.modTime, 12)
    cdh.writeUInt16LE(e.modDate, 14)
    cdh.writeUInt32LE(e.crc32, 16)
    cdh.writeUInt32LE(e.compSize, 20)
    cdh.writeUInt32LE(e.uncompSize, 24)
    cdh.writeUInt16LE(e.nameBuf.length, 28)
    cdh.writeUInt16LE(e.cdExtraBuf.length, 30)
    cdh.writeUInt16LE(e.commentBuf.length, 32)
    cdh.writeUInt16LE(e.diskStart, 34)
    cdh.writeUInt16LE(e.internalAttr, 36)
    cdh.writeUInt32LE(e.externalAttr, 38)
    cdh.writeUInt32LE(offset, 42)
    cdParts.push(cdh, e.nameBuf, e.cdExtraBuf, e.commentBuf)

    offset += 30 + e.nameBuf.length + e.localExtraBuf.length + e.compData.length
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.allocUnsafe(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, cdBuf, eocd])
}

/**
 * 面向大体积 `.docx`/`.pptx` 局部 XML 改写的无损快速替换：
 *  - 解析中央目录并保留未改动条目的原始 `compData` / `localExtraBuf` / `cdExtraBuf` 零重压缩直通；
 *  - 仅对回调调用 `entry.readBuffer()` 的条目按 `ZipParseOptions` 安全上限与 CRC32 校验按需解压；
 *  - 回调返回非空 Buffer 时重算 CRC32 并压缩替换该条目；未发生任何替换时不重打包（`buffer: null`）；
 *  - ZIP 结构异常或解析失败时返回 `null`。
 */
export function transformZipEntriesRaw(
  input: Uint8Array | Buffer,
  visitor: (entry: RawZipEntryHandle) => Buffer | Uint8Array | null | undefined,
  opts?: ZipParseOptions,
): TransformZipResult | null {
  try {
    const buf = Buffer.isBuffer(input)
      ? input
      : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
    if (buf.length < 22) return null

    const { maxEntryBytes, maxTotalBytes, verifyCrc32 } = resolveZipLimits(opts)

    const minEocd = Math.max(0, buf.length - 65_557)
    let eocd = -1
    for (let i = buf.length - 22; i >= minEocd; i -= 1) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        eocd = i
        break
      }
    }
    if (eocd < 0) return null

    const cdCount = buf.readUInt16LE(eocd + 10)
    const cdOffset = buf.readUInt32LE(eocd + 16)
    if (cdCount > 0 && cdOffset >= buf.length) return null

    const entries: RawZipEntryRecord[] = []
    let pos = cdOffset
    for (let i = 0; i < cdCount; i += 1) {
      if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) return null
      const versionMadeBy = buf.readUInt16LE(pos + 4)
      const versionNeeded = buf.readUInt16LE(pos + 6)
      const flags = buf.readUInt16LE(pos + 8)
      const method = buf.readUInt16LE(pos + 10)
      const modTime = buf.readUInt16LE(pos + 12)
      const modDate = buf.readUInt16LE(pos + 14)
      const entryCrc = buf.readUInt32LE(pos + 16)
      const compSize = buf.readUInt32LE(pos + 20)
      const uncompSize = buf.readUInt32LE(pos + 24)
      const nameLen = buf.readUInt16LE(pos + 28)
      const extraLen = buf.readUInt16LE(pos + 30)
      const commentLen = buf.readUInt16LE(pos + 32)
      const diskStart = buf.readUInt16LE(pos + 34)
      const internalAttr = buf.readUInt16LE(pos + 36)
      const externalAttr = buf.readUInt32LE(pos + 38)
      const localOffset = buf.readUInt32LE(pos + 42)

      const nameEnd = pos + 46 + nameLen
      const extraEnd = nameEnd + extraLen
      const commentEnd = extraEnd + commentLen
      if (commentEnd > buf.length) return null
      const nameBuf = buf.subarray(pos + 46, nameEnd)
      const cdExtraBuf = buf.subarray(nameEnd, extraEnd)
      const commentBuf = buf.subarray(extraEnd, commentEnd)
      pos = commentEnd

      if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) return null
      const lNameLen = buf.readUInt16LE(localOffset + 26)
      const lExtraLen = buf.readUInt16LE(localOffset + 28)
      const localExtraStart = localOffset + 30 + lNameLen
      const dataStart = localExtraStart + lExtraLen
      if (localExtraStart > buf.length || dataStart > buf.length || dataStart + compSize > buf.length) return null
      const localExtraBuf = buf.subarray(localExtraStart, dataStart)
      const compData = buf.subarray(dataStart, dataStart + compSize)
      const rawName = nameBuf.toString('utf8')
      const normName = rawName.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()

      entries.push({
        versionMadeBy,
        versionNeeded,
        flags,
        method,
        modTime,
        modDate,
        crc32: entryCrc,
        compSize,
        uncompSize,
        nameBuf,
        cdExtraBuf,
        commentBuf,
        diskStart,
        internalAttr,
        externalAttr,
        localExtraBuf,
        compData,
        rawName,
        normName,
      })
    }

    let changed = false
    let totalExtractedBytes = 0

    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i]
      let cachedRead: Buffer | null | undefined
      const handle: RawZipEntryHandle = {
        normName: e.normName,
        rawName: e.rawName,
        method: e.method,
        compSize: e.compSize,
        uncompSize: e.uncompSize,
        readBuffer: () => {
          if (cachedRead !== undefined) return cachedRead
          try {
            const decoded = extractEntrySafely(
              e.compData,
              e.method,
              e.crc32,
              e.uncompSize,
              e.rawName,
              maxEntryBytes,
              maxTotalBytes - totalExtractedBytes,
              verifyCrc32,
            )
            totalExtractedBytes += decoded.length
            cachedRead = decoded
            return decoded
          } catch {
            cachedRead = null
            return null
          }
        },
      }
      const replacement = visitor(handle)
      if (replacement != null) {
        const nextBuf = Buffer.isBuffer(replacement)
          ? replacement
          : Buffer.from(replacement.buffer, replacement.byteOffset, replacement.byteLength)
        const deflated = deflateRawSync(nextBuf)
        const useDeflate = deflated.length < nextBuf.length
        const nextComp = useDeflate ? deflated : nextBuf
        entries[i] = {
          ...e,
          method: useDeflate ? 8 : 0,
          crc32: crc32(nextBuf),
          compSize: nextComp.length,
          uncompSize: nextBuf.length,
          compData: nextComp,
        }
        changed = true
      }
    }

    if (!changed) return { changed: false, buffer: null }
    if (entries.length > 0xffff) return null
    return { changed: true, buffer: buildZipFromRawRecords(entries) }
  } catch {
    return null
  }
}
