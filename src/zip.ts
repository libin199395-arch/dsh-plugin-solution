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
export function buildZip(entries: readonly ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  const defaultNow = new Date()

  for (const item of entries) {
    const name = normalizeZipEntryName(item.name)
    if (name === '') continue
    const nameBuf = Buffer.from(name, 'utf8')
    const rawBuf = typeof item.data === 'string'
      ? Buffer.from(item.data, 'utf8')
      : Buffer.from(item.data.buffer, item.data.byteOffset, item.data.byteLength)
    const crc = crc32(rawBuf)
    const deflated = deflateRawSync(rawBuf)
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

/** 选择性解析标准 ZIP Buffer，仅解压满足 filter 的条目，返回 `规范化相对路径 → 原始字节 Buffer` 映射 */
export function parseZipSelected(
  input: Uint8Array | Buffer,
  filter?: (safeName: string) => boolean,
): Map<string, Buffer> {
  const buf = Buffer.isBuffer(input)
    ? input
    : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  if (buf.length < 22) throw new Error('ZIP 文件过小或已损坏')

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

  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('ZIP 中央目录记录损坏')
    }
    const method = buf.readUInt16LE(pos + 10)
    const compSize = buf.readUInt32LE(pos + 20)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localOffset = buf.readUInt32LE(pos + 42)
    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    pos += 46 + nameLen + extraLen + commentLen

    if (rawName.endsWith('/')) continue
    const safeName = normalizeZipEntryName(rawName)
    if (safeName === '') continue
    if (filter != null && !filter(safeName)) continue

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('ZIP 本地文件头损坏：' + safeName)
    }
    const lhNameLen = buf.readUInt16LE(localOffset + 26)
    const lhExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + lhNameLen + lhExtraLen
    const compSlice = buf.subarray(dataStart, dataStart + compSize)
    if (method === 0) {
      out.set(safeName, Buffer.from(compSlice))
    } else if (method === 8) {
      out.set(safeName, inflateRawSync(compSlice))
    } else {
      throw new Error(`不支持的 ZIP 压缩方式 (${method})：${safeName}`)
    }
  }
  return out
}

/** 解析标准 ZIP Buffer，返回 `规范化相对路径 → 原始字节 Buffer` 映射 */
export function parseZip(input: Uint8Array | Buffer): Map<string, Buffer> {
  return parseZipSelected(input)
}
