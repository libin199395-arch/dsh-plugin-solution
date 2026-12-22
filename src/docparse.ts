/**
 * 纯 TypeScript `.doc` 全变体解析器（core 层，零外部依赖，兼容鸿蒙 DSHM）。
 *
 * 自动按文件头魔数嗅探并分派 5 类真实/常见 `.doc` 形态：
 *  1. ZIP 伪 `.doc`（`PK\x03\x04`）：返回 `isDocxZip: true` 交由上层 `.docx` 无损解析；
 *  2. 标准 OLE2 Compound Binary File（`D0 CF 11 E0 A1 B1 1A E1`）：纯 TS 解析 CFBF、FIB、Piece Table（`PlcPcd` UTF-16LE/压缩单字节），剥离域代码、还原表格为 Markdown，并识别加密文档与旧版降级扫描；
 *  3. RTF 伪 `.doc`（`{\rtf`）：解码 `\uN` 与 `\'xx`（支持 `gb18030` / `utf-8`）及 RTF 表格；
 *  4. HTML / MHTML / WordprocessingML XML 伪 `.doc`：提取正文与 `<table>` 为 Markdown 表格；
 *  5. 30MB 体积保护与空/损坏文件明确报错。
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { parseZipSelected } from './zip.js'

export const MAX_DOC_BYTES = 30 * 1024 * 1024
export const MAX_OOXML_TEXT_BYTES = 200 * 1024 * 1024
const MAX_DOCX_ZIP_SNIFF_BYTES = MAX_OOXML_TEXT_BYTES

export interface ParsedDocResult {
  ok: true
  variant: 'ole2' | 'rtf' | 'html' | 'xml' | 'docx_zip'
  isDocxZip?: boolean
  text: string
  warnings: string[]
}

export interface ParsedDocFailure {
  ok: false
  error: string
}

export type ParseDocResult = ParsedDocResult | ParsedDocFailure

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])
const ENDOFCHAIN = 0xfffffffe
const FREESECT = 0xffffffff
const MAXREGSECT = 0xfffffffa

/** Windows-1252 0x80..0x9F 字符映射表（用于 MS-DOC 压缩单字节 Piece 解码） */
const CP1252_HIGH: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026,
  0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
  0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019,
  0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153,
  0x9e: 0x017e, 0x9f: 0x0178,
}

function decodeCp1252(bytes: Uint8Array): string {
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]
    parts.push(String.fromCharCode(CP1252_HIGH[b] ?? b))
  }
  return parts.join('')
}

function safeDecodeBytes(bytes: Uint8Array, encoding: string): string {
  try {
    return new TextDecoder(encoding, { fatal: false }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    } catch {
      return decodeCp1252(bytes)
    }
  }
}

function formatMarkdownTable(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return ''
  const colCount = rows.reduce((m, r) => Math.max(m, r.length), 0)
  if (colCount === 0) return ''
  const cleanCell = (v: string): string => v.replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
  const norm = rows.map((r) => {
    const padded: string[] = []
    for (let c = 0; c < colCount; c += 1) padded.push(cleanCell(r[c] ?? ''))
    return padded
  })
  const lines: string[] = []
  lines.push('| ' + norm[0].join(' | ') + ' |')
  lines.push('| ' + new Array(colCount).fill('---').join(' | ') + ' |')
  for (let i = 1; i < norm.length; i += 1) {
    lines.push('| ' + norm[i].join(' | ') + ' |')
  }
  return lines.join('\n')
}

/* ---------------- 1. OLE2 Compound Binary File (.doc) ---------------- */

interface CfbfDirEntry {
  name: string
  type: number
  startSector: number
  size: number
}

interface CfbfContainer {
  entries: CfbfDirEntry[]
  readStream: (entry: CfbfDirEntry) => Buffer
}

function parseCfbf(buf: Buffer): { ok: true; cfbf: CfbfContainer } | { ok: false; error: string } {
  if (buf.length < 512) return { ok: false, error: 'OLE2 文件头不完整（小于 512 字节）' }
  const sectorShift = buf.readUInt16LE(30)
  const miniSectorShift = buf.readUInt16LE(32)
  if (sectorShift < 7 || sectorShift > 16 || miniSectorShift < 3 || miniSectorShift > sectorShift) {
    return { ok: false, error: 'OLE2 扇区尺寸参数非法，文件可能已损坏' }
  }
  const sectorSize = 1 << sectorShift
  const miniSectorSize = 1 << miniSectorShift
  const fatSectorsCount = buf.readUInt32LE(44)
  const firstDirSector = buf.readUInt32LE(48)
  const miniStreamCutoff = buf.readUInt32LE(56)
  const firstMiniFatSector = buf.readUInt32LE(60)
  const miniFatSectorsCount = buf.readUInt32LE(64)
  const firstDifatSector = buf.readUInt32LE(68)
  const difatSectorsCount = buf.readUInt32LE(72)

  const sectorSlice = (secId: number): Buffer | null => {
    const off = (secId + 1) * sectorSize
    if (off < 0 || off >= buf.length) return null
    return buf.subarray(off, Math.min(buf.length, off + sectorSize))
  }

  // 1) DIFAT → FAT 扇区列表
  const fatSecIds: number[] = []
  for (let i = 0; i < 109; i += 1) {
    const id = buf.readUInt32LE(76 + i * 4)
    if (id < MAXREGSECT) fatSecIds.push(id)
  }
  if (difatSectorsCount > 0 && firstDifatSector < MAXREGSECT) {
    let cur = firstDifatSector
    const visited = new Set<number>()
    const perSec = Math.floor(sectorSize / 4) - 1
    for (let step = 0; step < difatSectorsCount && cur < MAXREGSECT && !visited.has(cur); step += 1) {
      visited.add(cur)
      const sec = sectorSlice(cur)
      if (sec == null || sec.length < 4) break
      const limit = Math.min(perSec, Math.floor(sec.length / 4) - 1)
      for (let i = 0; i < limit; i += 1) {
        const id = sec.readUInt32LE(i * 4)
        if (id < MAXREGSECT) fatSecIds.push(id)
      }
      cur = sec.readUInt32LE(perSec * 4)
    }
  }

  // 2) 读取 FAT
  const intsPerSec = Math.floor(sectorSize / 4)
  const effectiveFatSectors = fatSectorsCount > 0 ? Math.min(fatSectorsCount, fatSecIds.length) : fatSecIds.length
  const fat: number[] = []
  for (let i = 0; i < effectiveFatSectors; i += 1) {
    const sec = sectorSlice(fatSecIds[i])
    if (sec == null) continue
    const cnt = Math.min(intsPerSec, Math.floor(sec.length / 4))
    for (let j = 0; j < cnt; j += 1) fat.push(sec.readUInt32LE(j * 4))
  }

  const readFatChain = (startSec: number, expectedSize?: number): Buffer => {
    if (startSec >= MAXREGSECT || startSec === ENDOFCHAIN || startSec === FREESECT) return Buffer.alloc(0)
    const chunks: Buffer[] = []
    const visited = new Set<number>()
    let cur = startSec
    let total = 0
    const maxSectors = Math.max(fat.length, Math.ceil(buf.length / sectorSize)) + 2
    while (cur < MAXREGSECT && !visited.has(cur) && visited.size < maxSectors) {
      visited.add(cur)
      const sec = sectorSlice(cur)
      if (sec == null) break
      chunks.push(sec)
      total += sec.length
      if (expectedSize != null && total >= expectedSize) break
      cur = cur < fat.length ? fat[cur] : ENDOFCHAIN
    }
    const merged = Buffer.concat(chunks)
    return expectedSize != null && merged.length > expectedSize ? merged.subarray(0, expectedSize) : merged
  }

  // 3) 读取 Directory 目录项
  const dirBuf = readFatChain(firstDirSector)
  const entries: CfbfDirEntry[] = []
  for (let off = 0; off + 128 <= dirBuf.length; off += 128) {
    const type = dirBuf[off + 66]
    if (type === 0) continue
    const nameByteLen = Math.min(64, dirBuf.readUInt16LE(off + 64))
    const rawName = nameByteLen >= 2
      ? dirBuf.subarray(off, off + nameByteLen).toString('utf16le').replace(/\0+$/g, '')
      : ''
    const startSector = dirBuf.readUInt32LE(off + 116)
    const sizeLow = dirBuf.readUInt32LE(off + 120)
    const sizeHigh = sectorSize >= 4096 ? dirBuf.readUInt32LE(off + 124) : 0
    const size = sizeHigh > 0 ? sizeLow + sizeHigh * 0x100000000 : sizeLow
    entries.push({ name: rawName, type, startSector, size })
  }

  // 4) MiniFAT & Root MiniStream
  const rootEntry = entries.find((e) => e.type === 5) ?? entries[0]
  let miniStreamBuf: Buffer | null = null
  let miniFat: number[] | null = null

  const ensureMini = (): void => {
    if (miniStreamBuf != null) return
    miniStreamBuf = rootEntry != null && rootEntry.size > 0
      ? readFatChain(rootEntry.startSector, rootEntry.size)
      : Buffer.alloc(0)
    miniFat = []
    if (miniFatSectorsCount > 0 && firstMiniFatSector < MAXREGSECT) {
      const mfBuf = readFatChain(firstMiniFatSector, miniFatSectorsCount * sectorSize)
      for (let off = 0; off + 4 <= mfBuf.length; off += 4) miniFat.push(mfBuf.readUInt32LE(off))
    }
  }

  const readStream = (entry: CfbfDirEntry): Buffer => {
    if (entry.size <= 0 || entry.startSector >= MAXREGSECT) return Buffer.alloc(0)
    if (entry.type === 2 && entry.size < miniStreamCutoff) {
      ensureMini()
      if (miniStreamBuf != null && miniStreamBuf.length > 0 && miniFat != null) {
        const chunks: Buffer[] = []
        const visited = new Set<number>()
        let cur = entry.startSector
        let total = 0
        const maxSteps = Math.max(miniFat.length, Math.ceil(miniStreamBuf.length / miniSectorSize)) + 2
        while (cur < MAXREGSECT && !visited.has(cur) && visited.size < maxSteps) {
          visited.add(cur)
          const off = cur * miniSectorSize
          if (off >= miniStreamBuf.length) break
          chunks.push(miniStreamBuf.subarray(off, Math.min(miniStreamBuf.length, off + miniSectorSize)))
          total += miniSectorSize
          if (total >= entry.size) break
          cur = cur < miniFat.length ? miniFat[cur] : ENDOFCHAIN
        }
        const merged = Buffer.concat(chunks)
        return merged.length > entry.size ? merged.subarray(0, entry.size) : merged
      }
    }
    return readFatChain(entry.startSector, entry.size)
  }

  return { ok: true, cfbf: { entries, readStream } }
}

/** 剥离 Word 二进制域代码（`\x13` 起始、`\x14` 展示分隔、`\x15` 结束），保留嵌套域中的可见展示文本 */
function stripWordFieldCodes(raw: string): string {
  const out: string[] = []
  // 栈记录每层域状态：'instr'（丢弃指令）| 'result'（保留可见文本）
  const stack: Array<'instr' | 'result'> = []
  const isVisible = (): boolean => stack.every((s) => s === 'result')
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i)
    if (ch === 0x13) {
      stack.push('instr')
    } else if (ch === 0x14) {
      if (stack.length > 0) stack[stack.length - 1] = 'result'
    } else if (ch === 0x15) {
      if (stack.length > 0) stack.pop()
    } else if (isVisible()) {
      out.push(raw[i])
    }
  }
  return out.join('')
}

/** 将 MS-DOC 原始文本流转为结构化 Markdown（段落换行 + `\x07` 表格还原） */
function formatWordBinaryText(rawText: string): string {
  const noFields = stripWordFieldCodes(rawText)
  // 清理非表格控制符：保留 \t(0x09)、\n(0x0A)、\r(0x0D)、\x07(表格格/行)
  const cleaned = noFields
    .replace(/\u000b/g, '\n')
    .replace(/\u000c/g, '\r\r')
    .replace(/[\u0000-\u0006\u0008\u000e-\u001f]/g, '')

  // 拆分为文本块与表格行块
  const blocks: string[] = []
  const pendingTableRows: string[][] = []
  const flushTable = (): void => {
    if (pendingTableRows.length === 0) return
    blocks.push(formatMarkdownTable(pendingTableRows))
    pendingTableRows.length = 0
  }

  let i = 0
  const n = cleaned.length
  while (i < n) {
    // 定位当前片段：检查是否含 \x07（表格行以 \x07\x07 结束，单元格以 \x07 分隔）
    const nextBel = cleaned.indexOf('\u0007', i)
    const nextCr = cleaned.indexOf('\r', i)
    if (nextBel >= 0 && (nextCr < 0 || nextBel < nextCr)) {
      // 从 i 起收集一整行表格（直到 \x07\x07 或连续两个 \x07，或下一个纯文本段）
      const cells: string[] = []
      let pos = i
      while (pos < n) {
        const bPos = cleaned.indexOf('\u0007', pos)
        if (bPos < 0) {
          const tail = cleaned.slice(pos).trim()
          if (tail !== '') cells.push(tail)
          pos = n
          break
        }
        const cellText = cleaned.slice(pos, bPos).replace(/\r+/g, ' ').trim()
        cells.push(cellText)
        pos = bPos + 1
        // 行结束标记：紧跟一个 \x07（\x07\x07）或 \r\x07
        if (pos < n && cleaned.charCodeAt(pos) === 0x07) {
          pos += 1
          break
        }
        if (pos + 1 < n && cleaned.charCodeAt(pos) === 0x0d && cleaned.charCodeAt(pos + 1) === 0x07) {
          pos += 2
          break
        }
      }
      if (cells.some((c) => c !== '')) {
        pendingTableRows.push(cells)
      }
      i = pos
      continue
    }

    // 普通段落
    flushTable()
    const end = nextCr >= 0 ? nextCr : n
    const para = cleaned.slice(i, end).replace(/[ \t]+/g, ' ').trim()
    if (para !== '') blocks.push(para)
    i = end + 1
  }
  flushTable()

  return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 降级扫描 WordDocument 里的可读 UTF-16LE / GB18030 文本段（兼容 Word 6/7 或异常 Piece Table） */
function fallbackScanWordBinary(wd: Buffer): string {
  const runs: string[] = []
  // 优先扫描 UTF-16LE 连续可读字符
  let cur = ''
  const flushRun = (): void => {
    const trimmed = cur.replace(/\s+/g, ' ').trim()
    if (trimmed.length >= 6 && /[\u4e00-\u9fffA-Za-z0-9]/.test(trimmed)) {
      runs.push(trimmed)
    }
    cur = ''
  }
  for (let off = 0; off + 1 < wd.length; off += 2) {
    const code = wd.readUInt16LE(off)
    const isReadable = (code >= 0x4e00 && code <= 0x9fff)
      || (code >= 0x3000 && code <= 0x303f)
      || (code >= 0xff00 && code <= 0xffef)
      || (code >= 0x20 && code <= 0x7e)
      || code === 0x09 || code === 0x0a || code === 0x0d
    if (isReadable) {
      cur += code === 0x0d ? '\n' : String.fromCharCode(code)
    } else {
      flushRun()
    }
  }
  flushRun()
  if (runs.length > 0) {
    const deduped = [...new Set(runs)]
    return deduped.join('\n\n').trim()
  }
  // 兜底尝试 GB18030 解码可读中文/ASCII 片段
  const decoded = safeDecodeBytes(wd, 'gb18030')
  const matches = decoded.match(/[\u4e00-\u9fffA-Za-z0-9，。、；：！？（）【】《》“”‘’\s\-.,:;!?()]{8,}/g) ?? []
  return matches.map((s) => s.trim()).filter((s) => s.length >= 6).join('\n\n').trim()
}

function parseOle2Doc(buf: Buffer): ParseDocResult {
  const cfbfRes = parseCfbf(buf)
  if (!cfbfRes.ok) return cfbfRes
  const { cfbf } = cfbfRes
  const wdEntry = cfbf.entries.find((e) => e.type === 2 && e.name.toLowerCase() === 'worddocument')
  if (wdEntry == null) {
    return { ok: false, error: '该 OLE2 文件不包含 WordDocument 正文流，可能不是标准 .doc 文档（例如 .xls 或 .ppt）' }
  }
  const wd = cfbf.readStream(wdEntry)
  if (wd.length < 32) {
    return { ok: false, error: 'WordDocument 流过短或已损坏，无法读取 FIB 头' }
  }

  const warnings: string[] = []
  const nFib = wd.readUInt16LE(2)
  const flagsA = wd.readUInt16LE(10)
  const fEncrypted = (flagsA & 0x0100) !== 0
  if (fEncrypted) {
    return { ok: false, error: '该 .doc 文件已设置密码加密，请先解除密码保护或另存为未加密 .docx 后重试' }
  }

  const fWhichTblStm = (flagsA & 0x0200) !== 0
  const tblName = fWhichTblStm ? '1table' : '0table'
  const tblEntry = cfbf.entries.find((e) => e.type === 2 && e.name.toLowerCase() === tblName)
    ?? cfbf.entries.find((e) => e.type === 2 && (e.name.toLowerCase() === '1table' || e.name.toLowerCase() === '0table'))

  // 尝试按 [MS-DOC] Piece Table 解析（Word 97-2003, nFib >= 0x00C1）
  if (nFib >= 0x00c1 && tblEntry != null) {
    try {
      let pos = 32
      if (pos + 2 > wd.length) throw new Error('FIB csw 越界')
      const csw = wd.readUInt16LE(pos)
      pos += 2 + csw * 2
      if (pos + 2 > wd.length) throw new Error('FIB cslw 越界')
      const cslw = wd.readUInt16LE(pos)
      const fibRgLwOff = pos + 2
      const ccpText = cslw >= 4 && fibRgLwOff + 16 <= wd.length ? wd.readUInt32LE(fibRgLwOff + 12) : 0
      pos += 2 + cslw * 4
      if (pos + 2 > wd.length) throw new Error('FIB cbRgFcLcb 越界')
      const cbRgFcLcb = wd.readUInt16LE(pos)
      const fibRgFcLcbOff = pos + 2
      // FibRgFcLcb97 第 33 对（0-based）为 fcClx / lcbClx
      const clxPairOff = fibRgFcLcbOff + 33 * 8
      if (cbRgFcLcb <= 33 || clxPairOff + 8 > wd.length) throw new Error('FIB 缺少 fcClx/lcbClx')
      const fcClx = wd.readUInt32LE(clxPairOff)
      const lcbClx = wd.readUInt32LE(clxPairOff + 4)

      const tbl = cfbf.readStream(tblEntry)
      if (lcbClx > 0 && fcClx + lcbClx <= tbl.length) {
        const clx = tbl.subarray(fcClx, fcClx + lcbClx)
        let cp = 0
        while (cp < clx.length && clx[cp] === 0x01) {
          if (cp + 3 > clx.length) break
          const cbGrpprl = clx.readInt16LE(cp + 1)
          cp += 3 + Math.max(0, cbGrpprl)
        }
        if (cp + 5 <= clx.length && clx[cp] === 0x02) {
          const lcbPcdt = clx.readUInt32LE(cp + 1)
          const plcEnd = Math.min(clx.length, cp + 5 + lcbPcdt)
          const plcPcd = clx.subarray(cp + 5, plcEnd)
          if (plcPcd.length >= 16 && (plcPcd.length - 4) % 12 === 0) {
            const pieceCount = (plcPcd.length - 4) / 12
            const chunks: string[] = []
            let totalChars = 0
            for (let i = 0; i < pieceCount; i += 1) {
              const cpStart = plcPcd.readUInt32LE(i * 4)
              const cpEnd = plcPcd.readUInt32LE((i + 1) * 4)
              if (cpEnd <= cpStart) continue
              const charLen = cpEnd - cpStart
              const pcdOff = (pieceCount + 1) * 4 + i * 8
              const fcField = plcPcd.readUInt32LE(pcdOff + 2)
              const fCompressed = (fcField & 0x40000000) !== 0
              const fc = fcField & 0x3fffffff
              if (fCompressed) {
                const byteOff = fc >>> 1
                const endOff = Math.min(wd.length, byteOff + charLen)
                if (byteOff < wd.length) {
                  chunks.push(decodeCp1252(wd.subarray(byteOff, endOff)))
                  totalChars += endOff - byteOff
                }
              } else {
                const byteOff = fc
                const byteLen = charLen * 2
                const endOff = Math.min(wd.length, byteOff + byteLen)
                if (byteOff < wd.length && endOff > byteOff) {
                  const evenEnd = byteOff + ((endOff - byteOff) & ~1)
                  chunks.push(wd.subarray(byteOff, evenEnd).toString('utf16le'))
                  totalChars += (evenEnd - byteOff) >>> 1
                }
              }
              if (ccpText > 0 && totalChars >= ccpText) break
            }
            let raw = chunks.join('')
            if (ccpText > 0 && raw.length > ccpText) raw = raw.slice(0, ccpText)
            const formatted = formatWordBinaryText(raw)
            if (formatted !== '') {
              return { ok: true, variant: 'ole2', text: formatted, warnings }
            }
          }
        }
      }
    } catch (e) {
      warnings.push('Piece Table 解析异常（' + (e instanceof Error ? e.message : String(e)) + '），已自动切换降级文本扫描')
    }
  } else {
    warnings.push('检测到较旧版本 .doc（nFib=0x' + nFib.toString(16) + '），已自动切换降级文本扫描，排版与表格可能存在偏差')
  }

  // 降级扫描
  const fallback = fallbackScanWordBinary(wd)
  if (fallback === '') {
    return { ok: false, error: '未能从该 .doc 文件中提取到可读正文（可能为损坏文件或纯图片文档）' }
  }
  if (warnings.length === 0) {
    warnings.push('Piece Table 未包含有效文本，已通过降级文本扫描提取正文，排版可能存在偏差')
  }
  return { ok: true, variant: 'ole2', text: fallback, warnings }
}

/* ---------------- 2. RTF 伪 .doc 解析 ---------------- */

const RTF_SKIP_DESTINATIONS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'datafield',
  'fldinst', 'header', 'footer', 'headerl', 'headerr', 'headerf', 'footerl',
  'footerr', 'footerf', 'listtable', 'listoverridetable', 'revtbl', 'rsidtbl',
  'themedata', 'colorschememapping', 'datastore', 'latentstyles', 'xmlnstbl',
  'mmathPr', 'generator',
])

function codepageToEncoding(cpg: number): string {
  if (cpg === 65001) return 'utf-8'
  if (cpg === 936 || cpg === 54936) return 'gb18030'
  if (cpg === 950) return 'big5'
  if (cpg === 932) return 'shift_jis'
  if (cpg === 949) return 'euc-kr'
  if (cpg === 1252) return 'windows-1252'
  return 'gb18030'
}

function parseRtfDoc(buf: Buffer): ParseDocResult {
  const src = buf.toString('latin1')
  const warnings: string[] = []
  let encoding = 'gb18030'
  const cpgMatch = /\\ansicpg(\d+)/.exec(src.slice(0, 4096))
  if (cpgMatch != null) encoding = codepageToEncoding(Number(cpgMatch[1]))

  interface GroupState { uc: number; skip: boolean }
  const stack: GroupState[] = [{ uc: 1, skip: false }]
  const out: string[] = []
  const hexBytes: number[] = []
  let skipFallbackTokens = 0

  const flushHex = (): void => {
    if (hexBytes.length === 0) return
    const arr = new Uint8Array(hexBytes)
    hexBytes.length = 0
    if (!stack[stack.length - 1].skip) {
      out.push(safeDecodeBytes(arr, encoding))
    }
  }

  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]
    if (ch === '{') {
      flushHex()
      const top = stack[stack.length - 1]
      stack.push({ uc: top.uc, skip: top.skip })
      i += 1
      continue
    }
    if (ch === '}') {
      flushHex()
      if (stack.length > 1) stack.pop()
      i += 1
      continue
    }
    if (ch === '\r' || ch === '\n') {
      i += 1
      continue
    }
    const cur = stack[stack.length - 1]
    if (ch === '\\') {
      i += 1
      if (i >= n) break
      const next = src[i]
      if (next === "'") {
        // \'xx 十六进制字节转义
        const hex = src.slice(i + 1, i + 3)
        i += 3
        if (skipFallbackTokens > 0) {
          skipFallbackTokens -= 1
          continue
        }
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          hexBytes.push(parseInt(hex, 16))
        }
        continue
      }
      flushHex()
      if (next === '\\' || next === '{' || next === '}') {
        i += 1
        if (skipFallbackTokens > 0) { skipFallbackTokens -= 1; continue }
        if (!cur.skip) out.push(next)
        continue
      }
      if (next === '*') {
        cur.skip = true
        i += 1
        continue
      }
      if (next === '~') { i += 1; if (!cur.skip) out.push(' '); continue }
      if (next === '_') { i += 1; if (!cur.skip) out.push('-'); continue }
      if (next === '-') { i += 1; continue }
      if (next === '\r' || next === '\n') { i += 1; if (!cur.skip) out.push('\n'); continue }

      // 控制字 \word[num][space]
      let word = ''
      while (i < n && /[a-zA-Z]/.test(src[i])) { word += src[i]; i += 1 }
      let sign = 1
      let hasNum = false
      let numVal = 0
      if (i < n && src[i] === '-') { sign = -1; i += 1 }
      while (i < n && /[0-9]/.test(src[i])) {
        hasNum = true
        numVal = numVal * 10 + (src.charCodeAt(i) - 48)
        i += 1
      }
      const param = hasNum ? sign * numVal : undefined
      if (i < n && src[i] === ' ') i += 1

      if (RTF_SKIP_DESTINATIONS.has(word)) {
        cur.skip = true
        continue
      }
      if (word === 'uc' && param != null && param >= 0) {
        cur.uc = param
        continue
      }
      if (word === 'ansicpg' && param != null) {
        encoding = codepageToEncoding(param)
        continue
      }
      if (cur.skip) continue

      if (word === 'u' && param != null) {
        const code = param < 0 ? param + 65536 : param
        out.push(String.fromCharCode(code))
        skipFallbackTokens = cur.uc
      } else if (word === 'par' || word === 'line') {
        out.push('\n')
      } else if (word === 'tab') {
        out.push('\t')
      } else if (word === 'cell') {
        out.push('\u0007')
      } else if (word === 'row') {
        out.push('\u0007\u0007')
      } else if (word === 'emdash') {
        out.push('—')
      } else if (word === 'endash') {
        out.push('–')
      } else if (word === 'lquote') {
        out.push('‘')
      } else if (word === 'rquote') {
        out.push('’')
      } else if (word === 'ldblquote') {
        out.push('“')
      } else if (word === 'rdblquote') {
        out.push('”')
      } else if (word === 'bullet') {
        out.push('• ')
      }
      continue
    }

    flushHex()
    i += 1
    if (skipFallbackTokens > 0) {
      skipFallbackTokens -= 1
      continue
    }
    if (!cur.skip) out.push(ch)
  }
  flushHex()

  const combined = out.join('')
  const formatted = combined.includes('\u0007')
    ? formatWordBinaryText(combined.replace(/\n/g, '\r'))
    : combined
      .split(/\r?\n/)
      .map((l) => l.replace(/[ \t]+/g, ' ').trim())
      .filter((l) => l !== '')
      .join('\n\n')
      .trim()

  if (formatted === '') {
    return { ok: false, error: '该 RTF 格式 .doc 未提取到可读正文内容' }
  }
  return { ok: true, variant: 'rtf', text: formatted, warnings }
}

/* ---------------- 3. HTML / MHTML / WordprocessingML XML 伪 .doc ---------------- */

function decodeHtmlEntities(s: string): string {
  const named: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    ensp: ' ', emsp: ' ', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’',
    ldquo: '“', rdquo: '”', bull: '•', hellip: '…', copy: '©', reg: '®',
  }
  return s.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g, (full, hex, dec, name) => {
    if (hex != null) {
      const cp = parseInt(hex, 16)
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : full
    }
    if (dec != null) {
      const cp = parseInt(dec, 10)
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : full
    }
    return named[String(name).toLowerCase()] ?? full
  })
}

function decodeQuotedPrintable(raw: string, encoding: string): string {
  const unfolded = raw.replace(/=\r?\n/g, '')
  const bytes: number[] = []
  for (let i = 0; i < unfolded.length; i += 1) {
    if (unfolded[i] === '=' && i + 2 < unfolded.length && /^[0-9a-fA-F]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      bytes.push(unfolded.charCodeAt(i) & 0xff)
    }
  }
  return safeDecodeBytes(new Uint8Array(bytes), encoding)
}

function extractHtmlFromMhtml(raw: string): string | null {
  const bMatch = /boundary\s*=\s*"?([^"\r\n;]+)"?/i.exec(raw.slice(0, 4096))
  if (bMatch == null) return null
  const boundary = '--' + bMatch[1].trim()
  const parts = raw.split(boundary)
  for (const part of parts) {
    const sep = part.search(/\r?\n\r?\n/)
    if (sep < 0) continue
    const headers = part.slice(0, sep)
    if (!/content-type:\s*text\/html/i.test(headers)) continue
    const body = part.slice(sep).replace(/^\r?\n\r?\n/, '').replace(/\r?\n--\s*$/, '')
    const charset = /charset\s*=\s*"?([a-zA-Z0-9_-]+)"?/i.exec(headers)?.[1] ?? 'utf-8'
    if (/content-transfer-encoding:\s*base64/i.test(headers)) {
      const decodedBuf = Buffer.from(body.replace(/\s+/g, ''), 'base64')
      return safeDecodeBytes(decodedBuf, charset)
    }
    if (/content-transfer-encoding:\s*quoted-printable/i.test(headers)) {
      return decodeQuotedPrintable(body, charset)
    }
    return body
  }
  return null
}

function htmlToMarkdown(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|title|xml|o:[^>]+)\b[\s\S]*?<\/\1>/gi, '')

  // 提取 <table> 为占位 Markdown 表格
  const tableTokens: string[] = []
  s = s.replace(/<table\b[\s\S]*?<\/table>/gi, (tblHtml) => {
    const rows: string[][] = []
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi
    let trm: RegExpExecArray | null
    while ((trm = trRe.exec(tblHtml)) != null) {
      const cells: string[] = []
      const tdRe = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi
      let tdm: RegExpExecArray | null
      while ((tdm = tdRe.exec(trm[1])) != null) {
        const cellText = decodeHtmlEntities(
          tdm[1].replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ''),
        ).replace(/\s+/g, ' ').trim()
        cells.push(cellText)
      }
      if (cells.length > 0) rows.push(cells)
    }
    if (rows.length === 0) return '\n'
    const token = `\n\n__TABLE_TOKEN_${tableTokens.length}__\n\n`
    tableTokens.push(formatMarkdownTable(rows))
    return token
  })

  // 标题与块级标签换行
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl, inner) => {
    const txt = decodeHtmlEntities(String(inner).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    return txt !== '' ? `\n\n${'#'.repeat(Number(lvl))} ${txt}\n\n` : '\n'
  })
  s = s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|section|article|blockquote)>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')

  s = decodeHtmlEntities(s)
  for (let i = 0; i < tableTokens.length; i += 1) {
    s = s.replace(`__TABLE_TOKEN_${i}__`, tableTokens[i])
  }

  return s
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function parseWordXmlDoc(xml: string): ParseDocResult {
  const cleaned = xml.replace(/<!--[\s\S]*?-->/g, '')
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i.exec(cleaned)
  const scope = bodyMatch != null ? bodyMatch[1] : cleaned
  const blocks: string[] = []

  // 按顺序扫描顶层 <w:tbl> 与 <w:p>
  const tokenRe = /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/gi
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(scope)) != null) {
    const chunk = m[0]
    if (chunk.toLowerCase().startsWith('<w:tbl')) {
      const rows: string[][] = []
      const trRe = /<w:tr\b[\s\S]*?<\/w:tr>/gi
      let trm: RegExpExecArray | null
      while ((trm = trRe.exec(chunk)) != null) {
        const cells: string[] = []
        const tcRe = /<w:tc\b[\s\S]*?<\/w:tc>/gi
        let tcm: RegExpExecArray | null
        while ((tcm = tcRe.exec(trm[0])) != null) {
          const tParts: string[] = []
          const tRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gi
          let tm: RegExpExecArray | null
          while ((tm = tRe.exec(tcm[0])) != null) tParts.push(decodeHtmlEntities(tm[1]))
          cells.push(tParts.join('').replace(/\s+/g, ' ').trim())
        }
        if (cells.length > 0) rows.push(cells)
      }
      if (rows.length > 0) blocks.push(formatMarkdownTable(rows))
    } else {
      const tParts: string[] = []
      const tRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gi
      let tm: RegExpExecArray | null
      while ((tm = tRe.exec(chunk)) != null) tParts.push(decodeHtmlEntities(tm[1]))
      const line = tParts.join('').replace(/[ \t]+/g, ' ').trim()
      if (line !== '') blocks.push(line)
    }
  }
  const text = blocks.join('\n\n').trim()
  if (text === '') return { ok: false, error: '该 XML 格式 .doc 未提取到可读正文内容' }
  return { ok: true, variant: 'xml', text, warnings: [] }
}

function parseHtmlOrXmlDoc(buf: Buffer, headAscii: string): ParseDocResult {
  const lower = headAscii.toLowerCase()
  if (lower.includes('mime-version:') && lower.includes('multipart/')) {
    const rawLatin = buf.toString('latin1')
    const extracted = extractHtmlFromMhtml(rawLatin)
    if (extracted != null) {
      const md = htmlToMarkdown(extracted)
      if (md !== '') return { ok: true, variant: 'html', text: md, warnings: [] }
    }
  }

  // 检测编码（BOM / meta charset / UTF-8 / GB18030）
  let encoding = 'utf-8'
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) encoding = 'utf-16le'
  else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) encoding = 'utf-16be'
  else {
    const cs = /charset\s*=\s*["']?([a-zA-Z0-9_-]+)/i.exec(headAscii)?.[1]?.toLowerCase()
    if (cs === 'gb2312' || cs === 'gbk' || cs === 'gb18030') encoding = 'gb18030'
    else if (cs === 'big5') encoding = 'big5'
  }
  const decoded = safeDecodeBytes(buf, encoding).replace(/^\uFEFF/, '')
  if (decoded.includes('<w:wordDocument') || decoded.includes('<w:body') || decoded.includes('Word.Document')) {
    return parseWordXmlDoc(decoded)
  }
  const md = htmlToMarkdown(decoded)
  if (md === '') return { ok: false, error: '该 HTML 格式 .doc 未提取到可读正文内容' }
  return { ok: true, variant: 'html', text: md, warnings: [] }
}

/* ---------------- 公开入口 ---------------- */

export function parseDocBuffer(buf: Buffer): ParseDocResult {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { ok: false, error: '文件是空的，无法解析 .doc' }
  }
  if (buf.length > MAX_DOC_BYTES) {
    return { ok: false, error: `文件超过 30MB 上限（当前 ${buf.length} 字节）` }
  }

  // 1) ZIP 魔数（改后缀的 .docx）
  if (buf.length >= 4 && buf.subarray(0, 4).equals(ZIP_MAGIC)) {
    return {
      ok: true,
      variant: 'docx_zip',
      isDocxZip: true,
      text: '',
      warnings: ['检测到该 .doc 文件实际为 OOXML (.docx) 压缩包，已自动按 .docx 无损解析'],
    }
  }

  // 2) 标准 OLE2 Compound Binary File
  if (buf.length >= 8 && buf.subarray(0, 8).equals(OLE2_MAGIC)) {
    return parseOle2Doc(buf)
  }

  // 3) 文本头嗅探：RTF / HTML / MHTML / WordprocessingML XML
  const head = buf.subarray(0, Math.min(buf.length, 4096)).toString('latin1').replace(/^\xEF\xBB\xBF/, '')
  const trimmedHead = head.trimStart()
  if (trimmedHead.startsWith('{\\rtf')) {
    return parseRtfDoc(buf)
  }
  const headLower = trimmedHead.toLowerCase()
  if (
    headLower.startsWith('<!doctype html')
    || headLower.startsWith('<html')
    || headLower.startsWith('<?xml')
    || headLower.startsWith('mime-version:')
    || headLower.includes('<html')
    || headLower.includes('<body')
    || headLower.includes('<w:worddocument')
    || headLower.includes('<table')
  ) {
    return parseHtmlOrXmlDoc(buf, head)
  }

  return {
    ok: false,
    error: '无法识别该 .doc 文件格式（文件头既非标准 OLE2 二进制、也非 RTF/HTML/XML/ZIP，可能已损坏）',
  }
}

export function parseDocFile(filePath: string): ParseDocResult {
  try {
    if (!existsSync(filePath)) return { ok: false, error: '文件不存在：' + filePath }
    const st = statSync(filePath)
    if (!st.isFile()) return { ok: false, error: '目标路径不是文件：' + filePath }
    if (st.size <= 0) return { ok: false, error: '文件是空的：' + filePath }
    if (st.size > MAX_DOC_BYTES) {
      if (st.size <= MAX_DOCX_ZIP_SNIFF_BYTES) {
        const fd = openSync(filePath, 'r')
        try {
          const head = Buffer.alloc(4)
          const bytesRead = readSync(fd, head, 0, 4, 0)
          if (bytesRead === 4 && head.equals(ZIP_MAGIC)) {
            return {
              ok: true,
              variant: 'docx_zip',
              isDocxZip: true,
              text: '',
              warnings: [],
            }
          }
        } finally {
          closeSync(fd)
        }
      }
      return { ok: false, error: `文件超过 30MB 上限（当前 ${st.size} 字节）` }
    }
    const buf = readFileSync(filePath)
    return parseDocBuffer(buf)
  } catch (e) {
    return { ok: false, error: '读取 .doc 文件失败：' + (e instanceof Error ? e.message : String(e)) }
  }
}

/* ---------------- 5. 纯 TS .docx / .pptx 轻量文本与表格提取（OOXML） ---------------- */

/** ECMA-376 OOXML 属性修订历史快照标签集合（终稿解析前必须整子树剥离） */
export const OOXML_PR_CHANGE_TAGS: ReadonlySet<string> = new Set([
  'w:pPrChange',
  'w:rPrChange',
  'w:tblPrChange',
  'w:tblGridChange',
  'w:trPrChange',
  'w:tcPrChange',
  'w:sectPrChange',
  'w:numberingChange',
])

export function extractDirectXmlChildren(parentXml: string, tagName: string): string[] {
  const out: string[] = []
  const tagRe = /<(\/?)([A-Za-z0-9_:-]+)(?:\s[^<>]*?)?(\/?)>/g
  let depth = 0
  let inStart = -1
  let innerDepth = 0
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(parentXml)) != null) {
    const slash = m[1]
    const name = m[2]
    const selfClose = m[3]
    if (inStart >= 0) {
      if (slash === '' && selfClose === '') innerDepth += 1
      else if (slash === '/') {
        innerDepth -= 1
        if (innerDepth === 0) {
          out.push(parentXml.slice(inStart, m.index + m[0].length))
          inStart = -1
        }
      }
      continue
    }
    if (depth === 0 && slash === '' && name === tagName) {
      if (selfClose === '/') out.push(m[0])
      else { inStart = m.index; innerDepth = 1 }
    } else if (slash === '' && selfClose === '') {
      depth += 1
    } else if (slash === '/' && depth > 0) {
      depth -= 1
    }
  }
  return out
}

export function innerXmlOf(elXml: string): string {
  const openEnd = elXml.indexOf('>')
  const closeStart = elXml.lastIndexOf('</')
  if (openEnd < 0 || closeStart <= openEnd) return ''
  return elXml.slice(openEnd + 1, closeStart)
}

export function stripXmlBlocks(xml: string, skipTags: ReadonlySet<string>): string {
  const tagRe = /<(\/?)([A-Za-z0-9_:-]+)(?:\s[^<>]*?)?(\/?)>/g
  let out = ''
  let last = 0
  let skipDepth = 0
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(xml)) != null) {
    const slash = m[1]
    const name = m[2]
    const selfClose = m[3]
    if (skipDepth > 0) {
      if (slash === '' && selfClose === '') skipDepth += 1
      else if (slash === '/') {
        skipDepth -= 1
        if (skipDepth === 0) last = m.index + m[0].length
      }
      continue
    }
    if (slash === '' && skipTags.has(name)) {
      out += xml.slice(last, m.index)
      if (selfClose === '/') last = m.index + m[0].length
      else skipDepth = 1
    }
  }
  if (skipDepth === 0) out += xml.slice(last)
  return out
}

/** 剥离全部 OOXML 属性修订历史快照子树（`*PrChange` / `w:numberingChange`），不影响正文 `<w:ins>`/`<w:del>` */
export function stripOoxmlPrChanges(xml: string): string {
  if (xml === '' || !xml.includes('Change')) return xml
  return stripXmlBlocks(xml, OOXML_PR_CHANGE_TAGS)
}

/** 从元素内部 XML 提取直接子级属性块（如 `w:pPr`/`w:rPr`/`w:tcPr`/`w:tblPr`）的生效内部 XML（已剥离 `*PrChange`） */
export function extractEffectiveDirectPropFromInner(innerXml: string, propTag: string): string {
  if (innerXml === '') return ''
  const direct = extractDirectXmlChildren(innerXml, propTag)[0]
  if (direct == null) return ''
  return stripOoxmlPrChanges(innerXmlOf(direct))
}

/** 从完整 XML 元素提取直接子级属性块的生效内部 XML（栈式平衡提取，严禁被内层 `*PrChange` 截断或嵌套文本框污染） */
export function extractEffectiveOoxmlProp(elXml: string, propTag: string): string {
  const inner = innerXmlOf(elXml)
  if (inner === '') return ''
  return extractEffectiveDirectPropFromInner(inner, propTag)
}

function stripDirectXmlChildren(parentInnerXml: string, tagName: string): string {
  const tagRe = /<(\/?)([A-Za-z0-9_:-]+)(?:\s[^<>]*?)?(\/?)>/g
  let out = ''
  let last = 0
  let depth = 0
  let skipDepth = 0
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(parentInnerXml)) != null) {
    const slash = m[1]
    const name = m[2]
    const selfClose = m[3]
    if (skipDepth > 0) {
      if (slash === '' && selfClose === '') skipDepth += 1
      else if (slash === '/') {
        skipDepth -= 1
        if (skipDepth === 0) last = m.index + m[0].length
      }
      continue
    }
    if (depth === 0 && slash === '' && name === tagName) {
      out += parentInnerXml.slice(last, m.index)
      if (selfClose === '/') last = m.index + m[0].length
      else skipDepth = 1
    } else if (slash === '' && selfClose === '') {
      depth += 1
    } else if (slash === '/' && depth > 0) {
      depth -= 1
    }
  }
  if (skipDepth === 0) out += parentInnerXml.slice(last)
  return out
}

/** ECMA-376 §17.13.5.15 / §17.13.5.22：检测段落生效 `<w:pPr><w:rPr>` 是否标记了已删除或移出的段落回车符 */
export function hasDeletedParaMark(pXml: string): boolean {
  if (!pXml.includes('<w:del') && !pXml.includes('<w:moveFrom')) return false
  const pPr = extractEffectiveOoxmlProp(pXml, 'w:pPr')
  if (pPr === '' || (!pPr.includes('<w:del') && !pPr.includes('<w:moveFrom'))) return false
  const pPrRPr = extractDirectXmlChildren(pPr, 'w:rPr')[0]
  if (pPrRPr == null) return false
  return /<w:(?:del|moveFrom)(?=[\s/>])/.test(innerXmlOf(pPrRPr))
}

function extractParaBodyWithoutPPr(pXml: string): string {
  const inner = innerXmlOf(pXml)
  if (inner === '') return ''
  return stripDirectXmlChildren(inner, 'w:pPr')
}

function prependContentToPara(paraXml: string, prefixContent: string): string {
  if (prefixContent === '') return paraXml
  const openEnd = paraXml.indexOf('>')
  if (openEnd < 0) return paraXml
  if (paraXml[openEnd - 1] === '/') {
    const openTag = paraXml.slice(0, openEnd - 1).trimEnd() + '>'
    return openTag + prefixContent + '</w:p>'
  }
  const closeStart = paraXml.lastIndexOf('</')
  if (closeStart <= openEnd) return paraXml
  const openTag = paraXml.slice(0, openEnd + 1)
  const closeTag = paraXml.slice(closeStart)
  const inner = paraXml.slice(openEnd + 1, closeStart)
  const directPPr = extractDirectXmlChildren(inner, 'w:pPr')[0]
  if (directPPr != null) {
    const rest = stripDirectXmlChildren(inner, 'w:pPr')
    return openTag + directPPr + prefixContent + rest + closeTag
  }
  return openTag + prefixContent + inner + closeTag
}

/**
 * 按 ECMA-376 §17.13.5.15 合并修订模式下「已删除段落回车符」的相邻 `<w:p>`：
 *  - 丢弃被删回车符段落自身的 `<w:pPr>`，保留正文 runs/修订/图片/批注锚点并前置拼入紧随的下一个 `<w:p>`；
 *  - 合并后的完整段落严格采用最终保留回车符的 `<w:p>` 的 `<w:pPr>`；
 *  - 支持连续多个 `<w:p>` 链式合段；容器末尾或紧跟非 `<w:p>` 时原样保留不丢字。
 */
export function mergeDeletedParaBreaksInBlocks<T extends { xml: string }>(
  blocks: readonly T[],
  isPara: (item: T) => boolean,
  withXml: (item: T, xml: string) => T,
): T[] {
  const out: T[] = []
  let pendingContent = ''
  for (let i = 0; i < blocks.length; i += 1) {
    const cur = blocks[i]
    if (!isPara(cur)) {
      out.push(cur)
      continue
    }
    const mergedXml = pendingContent !== '' ? prependContentToPara(cur.xml, pendingContent) : cur.xml
    pendingContent = ''
    const next = blocks[i + 1]
    if (next != null && isPara(next) && hasDeletedParaMark(mergedXml)) {
      pendingContent = extractParaBodyWithoutPPr(mergedXml)
      continue
    }
    out.push(mergedXml === cur.xml ? cur : withXml(cur, mergedXml))
  }
  return out
}

export function mergeDeletedParaBreaks(paraXmls: readonly string[]): string[] {
  if (paraXmls.length <= 1) return [...paraXmls]
  const wrapped = paraXmls.map((xml) => ({ xml }))
  return mergeDeletedParaBreaksInBlocks(
    wrapped,
    () => true,
    (_item, xml) => ({ xml }),
  ).map((item) => item.xml)
}

const SKIP_DOCX_INLINE_TAGS: ReadonlySet<string> = new Set([
  'w:pPr',
  'w:del',
  'w:moveFrom',
  'w:instrText',
  'w:delText',
  ...OOXML_PR_CHANGE_TAGS,
])

export type ExtractOoxmlMarkdownResult =
  | { ok: true; text: string; warnings: string[] }
  | { ok: false; error: string }

function findZipEntryCI(entries: ReadonlyMap<string, Buffer>, targetPath: string): Buffer | undefined {
  const exact = entries.get(targetPath)
  if (exact != null) return exact
  const lower = targetPath.toLowerCase()
  for (const [k, v] of entries) {
    if (k.toLowerCase() === lower) return v
  }
  return undefined
}

/** 剥离 `<mc:AlternateContent>` 中的 `<mc:Fallback>` 分支，避免同一文本框被重复提取两次 */
function stripAlternateContentFallbacks(xml: string): string {
  return xml.replace(/<mc:AlternateContent\b[\s\S]*?<\/mc:AlternateContent>/gi, (block) => {
    const choiceMatch = /<mc:Choice\b[^>]*>([\s\S]*?)<\/mc:Choice>/i.exec(block)
    if (choiceMatch != null) return choiceMatch[1]
    const fallbackMatch = /<mc:Fallback\b[^>]*>([\s\S]*?)<\/mc:Fallback>/i.exec(block)
    return fallbackMatch != null ? fallbackMatch[1] : block
  })
}

/**
 * 寻找从 `startPos` 开始的同名平衡 XML 元素闭标签结束位置（支持同类嵌套，如嵌套表格或文本框内段落）。
 * 返回闭标签之后的索引；找不到返回 `-1`。
 */
function findBalancedElementEnd(xml: string, tagName: string, startPos: number): number {
  const openTagEnd = xml.indexOf('>', startPos)
  if (openTagEnd < 0) return -1
  if (xml[openTagEnd - 1] === '/') return openTagEnd + 1

  const re = new RegExp(`<(/?)${tagName}(?=[\\s/>])[^>]*>`, 'gi')
  re.lastIndex = openTagEnd + 1
  let depth = 1
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    const isClose = m[1] === '/'
    const isSelfClose = !isClose && m[0].endsWith('/>')
    if (isSelfClose) continue
    depth += isClose ? -1 : 1
    if (depth === 0) return re.lastIndex
  }
  return -1
}

/** 收集片段内按出现顺序排列的直接平衡子元素（跳过嵌套在同类型元素内部的子元素） */
function extractBalancedElements(xml: string, tagName: string): string[] {
  const out: string[] = []
  const openRe = new RegExp(`<${tagName}(?=[\\s/>])[^>]*>`, 'gi')
  let pos = 0
  while (pos < xml.length) {
    openRe.lastIndex = pos
    const m = openRe.exec(xml)
    if (m == null) break
    const endPos = findBalancedElementEnd(xml, tagName, m.index)
    if (endPos < 0) break
    out.push(xml.slice(m.index, endPos))
    pos = endPos
  }
  return out
}

/** 收集 `<w:body>` 或 `<w:txbxContent>` 内按真实出现顺序排列的顶层 `<w:p>` 与 `<w:tbl>`（透穿 `<w:sdt>` 等包装） */
function extractOrderedWordBlocks(xml: string): Array<{ kind: 'p' | 'tbl'; xml: string }> {
  const out: Array<{ kind: 'p' | 'tbl'; xml: string }> = []
  const tokenRe = /<w:(tbl|p)(?=[\s/>])[^>]*>/gi
  let pos = 0
  while (pos < xml.length) {
    tokenRe.lastIndex = pos
    const m = tokenRe.exec(xml)
    if (m == null) break
    const kind = m[1].toLowerCase() === 'tbl' ? 'tbl' : 'p'
    const tagName = kind === 'tbl' ? 'w:tbl' : 'w:p'
    const endPos = findBalancedElementEnd(xml, tagName, m.index)
    if (endPos < 0) break
    out.push({ kind, xml: xml.slice(m.index, endPos) })
    pos = endPos
  }
  return out
}

function parseDocxHeadingStyleMap(stylesXml: string | undefined): Map<string, number> {
  const map = new Map<string, number>()
  if (stylesXml == null || stylesXml === '') return map
  const cleanedStyles = stripOoxmlPrChanges(stylesXml.replace(/<!--[\s\S]*?-->/g, ''))
  const styles = extractBalancedElements(cleanedStyles, 'w:style')
  for (const stXml of styles) {
    const idMatch = /\bw:styleId\s*=\s*["']([^"']+)["']/i.exec(stXml)
    if (idMatch == null) continue
    const styleId = idMatch[1].trim().toLowerCase()
    if (styleId === '') continue
    const pPr = extractEffectiveOoxmlProp(stXml, 'w:pPr')
    const olScope = pPr !== '' ? pPr : stXml
    const outlineMatch = /<w:outlineLvl\b[^>]*\bw:val\s*=\s*["'](\d+)["']/i.exec(olScope)
    if (outlineMatch != null) {
      const lvl = Number.parseInt(outlineMatch[1], 10) + 1
      if (lvl >= 1 && lvl <= 6) {
        map.set(styleId, lvl)
        continue
      }
    }
    const nameMatch = /<w:name\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(stXml)
    const styleName = (nameMatch?.[1] ?? '').trim()
    const hMatch = /^(?:heading|标题)\s*([1-6])$/i.exec(styleName)
    if (hMatch != null) {
      map.set(styleId, Number.parseInt(hMatch[1], 10))
    } else if (/^title$/i.test(styleName)) {
      map.set(styleId, 1)
    } else if (/^subtitle$/i.test(styleName)) {
      map.set(styleId, 2)
    }
  }
  return map
}

function detectDocxParagraphHeadingLevel(
  pXml: string,
  headingStyles: ReadonlyMap<string, number>,
): number {
  const pPr = extractEffectiveOoxmlProp(pXml, 'w:pPr')
  if (pPr === '') return 0
  const outlineMatch = /<w:outlineLvl\b[^>]*\bw:val\s*=\s*["'](\d+)["']/i.exec(pPr)
  if (outlineMatch != null) {
    const raw = Number.parseInt(outlineMatch[1], 10)
    const lvl = raw + 1
    if (lvl >= 1 && lvl <= 6) return lvl
    if (raw >= 9) return 0
  }
  const styleMatch = /<w:pStyle\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(pPr)
  if (styleMatch == null) return 0
  const rawStyle = styleMatch[1].trim()
  const mapped = headingStyles.get(rawStyle.toLowerCase())
  if (mapped != null) return mapped
  const directMatch = /^(?:heading|标题)\s*([1-6])$/i.exec(rawStyle)
  if (directMatch != null) return Number.parseInt(directMatch[1], 10)
  if (/^title$/i.test(rawStyle)) return 1
  if (/^subtitle$/i.test(rawStyle)) return 2
  return 0
}

function extractWordInlineText(pXmlWithoutTextboxes: string): string {
  // 栈式去掉 <w:pPr>、已删除/移出修订（<w:del>/<w:moveFrom>）、属性修订历史与域指令（<w:instrText>）
  const cleaned = stripXmlBlocks(pXmlWithoutTextboxes, SKIP_DOCX_INLINE_TAGS)
  const parts: string[] = []
  const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/?>/gi
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(cleaned)) !== null) {
    if (m[1] !== undefined) {
      parts.push(decodeHtmlEntities(m[1]))
    } else {
      const kind = (m[2] ?? '').toLowerCase()
      parts.push(kind === 'tab' ? '\t' : '\n')
    }
  }
  return parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .trim()
}

function renderDocxTableToMarkdown(
  tblXml: string,
  headingStyles: ReadonlyMap<string, number>,
): string {
  const trList = extractBalancedElements(tblXml, 'w:tr')
  const rows: string[][] = []
  for (const trXml of trList) {
    const tcList = extractBalancedElements(trXml, 'w:tc')
    const cells: string[] = []
    for (const tcXml of tcList) {
      const tcPr = extractEffectiveOoxmlProp(tcXml, 'w:tcPr')
      const gridSpanMatch = /<w:gridSpan\b[^>]*\bw:val\s*=\s*["'](\d+)["']/i.exec(tcPr)
      const span = Math.max(1, Math.min(32, gridSpanMatch != null ? Number.parseInt(gridSpanMatch[1], 10) || 1 : 1))
      const vMergeMatch = /<w:vMerge\b([^>]*)\/?>/i.exec(tcPr)
      const isVMergeContinue = vMergeMatch != null && !/\bw:val\s*=\s*["']restart["']/i.test(vMergeMatch[1])

      let cellText = ''
      if (!isVMergeContinue) {
        const innerLines = renderDocxContainerBlocks(tcXml, headingStyles, true)
        cellText = innerLines.join(' ').replace(/\s+/g, ' ').trim()
      }
      cells.push(cellText)
      for (let s = 1; s < span; s += 1) cells.push('')
    }
    if (cells.length > 0) rows.push(cells)
  }
  return formatMarkdownTable(rows)
}

function renderDocxContainerBlocks(
  containerXml: string,
  headingStyles: ReadonlyMap<string, number>,
  insideCell = false,
): string[] {
  const blocks: string[] = []
  const items = mergeDeletedParaBreaksInBlocks(
    extractOrderedWordBlocks(containerXml),
    (item) => item.kind === 'p',
    (item, xml) => ({ ...item, xml }),
  )
  for (const item of items) {
    if (item.kind === 'tbl') {
      const mdTbl = renderDocxTableToMarkdown(item.xml, headingStyles)
      if (mdTbl !== '') blocks.push(mdTbl)
      continue
    }

    // 分离文本框内容，防止文本框内段落与外层段落粘连或丢失
    const txbxContents = extractBalancedElements(item.xml, 'w:txbxContent')
    let outerXml = item.xml
    for (const txbx of txbxContents) {
      outerXml = outerXml.replace(txbx, '')
    }

    const text = extractWordInlineText(outerXml)
    if (text !== '') {
      const lvl = insideCell ? 0 : detectDocxParagraphHeadingLevel(outerXml, headingStyles)
      if (lvl > 0 && !text.includes('\n')) {
        blocks.push(`${'#'.repeat(lvl)} ${text}`)
      } else {
        blocks.push(text)
      }
    }

    for (const txbx of txbxContents) {
      const subBlocks = renderDocxContainerBlocks(txbx, headingStyles, insideCell)
      for (const sb of subBlocks) {
        if (sb !== '') blocks.push(sb)
      }
    }
  }
  return blocks
}

/**
 * 纯 TS 轻量 `.docx` 文本与表格提取（`parseZipSelected` 跳过 `word/media/` 大图，支持最高 200 MB）：
 * 按文档真实出现顺序还原标题、正文段落、表格（含 `gridSpan`/`vMerge`）与文本框内容。
 */
export function extractDocxBufferToMarkdown(buf: Buffer): ExtractOoxmlMarkdownResult {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { ok: false, error: '文件为空，无法解析 .docx' }
  }
  if (buf.length > MAX_OOXML_TEXT_BYTES) {
    return { ok: false, error: `文件超过 200MB 上限（当前 ${buf.length} 字节）` }
  }
  if (buf.length < 4 || !buf.subarray(0, 4).equals(ZIP_MAGIC)) {
    return { ok: false, error: '该文件不是合法的 .docx（缺少 ZIP 魔数头）' }
  }

  let entries: Map<string, Buffer>
  try {
    entries = parseZipSelected(buf, (name) => {
      const lower = name.toLowerCase()
      return lower === 'word/document.xml'
        || lower === 'word/styles.xml'
        || /^word\/(?:header|footer)\d*\.xml$/.test(lower)
    })
  } catch (e) {
    return { ok: false, error: '解析 .docx ZIP 容器失败：' + (e instanceof Error ? e.message : String(e)) }
  }

  const docBuf = findZipEntryCI(entries, 'word/document.xml')
  if (docBuf == null) {
    return { ok: false, error: '不是合法的 .docx（缺少 word/document.xml）' }
  }

  const stylesBuf = findZipEntryCI(entries, 'word/styles.xml')
  const headingStyles = parseDocxHeadingStyleMap(stylesBuf?.toString('utf8'))

  const rawDocXml = stripAlternateContentFallbacks(
    docBuf.toString('utf8').replace(/<!--[\s\S]*?-->/g, ''),
  )
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i.exec(rawDocXml)
  const bodyXml = bodyMatch != null ? bodyMatch[1] : rawDocXml
  const blocks = renderDocxContainerBlocks(bodyXml, headingStyles, false)
  const warnings: string[] = []

  // 若主正文为空，尝试从页眉/页脚兜底提取非纯数字可读文本
  if (blocks.length === 0) {
    const hfEntries = [...entries.entries()]
      .filter(([k]) => /^word\/(?:header|footer)\d*\.xml$/i.test(k))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    for (const [, hfBuf] of hfEntries) {
      const hfXml = stripAlternateContentFallbacks(hfBuf.toString('utf8').replace(/<!--[\s\S]*?-->/g, ''))
      const hfBlocks = renderDocxContainerBlocks(hfXml, headingStyles, false)
        .filter((line) => !/^\d+$/.test(line.trim()))
      for (const b of hfBlocks) blocks.push(b)
    }
    if (blocks.length > 0) {
      warnings.push('文档正文为空，已从页眉/页脚提取可读文本')
    }
  }

  const text = blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
  if (text === '') {
    return { ok: false, error: '该 .docx 未提取到可读正文或表格内容（可能为纯图片文档）' }
  }
  return { ok: true, text, warnings }
}

export function extractDocxTextToMarkdown(filePath: string): ExtractOoxmlMarkdownResult {
  try {
    if (!existsSync(filePath)) return { ok: false, error: '文件不存在：' + filePath }
    const st = statSync(filePath)
    if (!st.isFile()) return { ok: false, error: '目标路径不是文件：' + filePath }
    if (st.size <= 0) return { ok: false, error: '文件是空的：' + filePath }
    if (st.size > MAX_OOXML_TEXT_BYTES) {
      return { ok: false, error: `文件超过 200MB 上限（当前 ${st.size} 字节）` }
    }
    return extractDocxBufferToMarkdown(readFileSync(filePath))
  } catch (e) {
    return { ok: false, error: '读取 .docx 文件失败：' + (e instanceof Error ? e.message : String(e)) }
  }
}

function extractDrawingParagraphText(pXml: string): string {
  const parts: string[] = []
  const tokenRe = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:(br|tab)\b[^>]*\/?>/gi
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(pXml)) !== null) {
    if (m[1] !== undefined) {
      parts.push(decodeHtmlEntities(m[1]))
    } else {
      parts.push((m[2] ?? '').toLowerCase() === 'tab' ? '\t' : '\n')
    }
  }
  return parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .trim()
}

function renderPptxTableToMarkdown(tblXml: string): string {
  const trList = extractBalancedElements(tblXml, 'a:tr')
  const rows: string[][] = []
  for (const trXml of trList) {
    const tcList = extractBalancedElements(trXml, 'a:tc')
    const cells: string[] = []
    for (const tcXml of tcList) {
      const pList = extractBalancedElements(tcXml, 'a:p')
      const lines = pList.map(extractDrawingParagraphText).filter((s) => s !== '')
      cells.push(lines.join(' ').replace(/\s+/g, ' ').trim())
    }
    if (cells.length > 0) rows.push(cells)
  }
  return formatMarkdownTable(rows)
}

function extractPptxSlideBlocks(slideXml: string): string[] {
  const cleaned = stripAlternateContentFallbacks(slideXml.replace(/<!--[\s\S]*?-->/g, ''))
  const blocks: string[] = []
  const tables = extractBalancedElements(cleaned, 'a:tbl')
  let withoutTables = cleaned
  for (let i = 0; i < tables.length; i += 1) {
    withoutTables = withoutTables.replace(tables[i], `\n__PPTX_TBL_${i}__\n`)
  }

  // 按表格与普通段落混合顺序输出
  const segments = withoutTables.split(/(__PPTX_TBL_\d+__)/)
  for (const seg of segments) {
    const tblTok = /^__PPTX_TBL_(\d+)__$/.exec(seg)
    if (tblTok != null) {
      const mdTbl = renderPptxTableToMarkdown(tables[Number(tblTok[1])])
      if (mdTbl !== '') blocks.push(mdTbl)
      continue
    }
    const pList = extractBalancedElements(seg, 'a:p')
    for (const pXml of pList) {
      const line = extractDrawingParagraphText(pXml)
      if (line !== '') blocks.push(line)
    }
  }
  return blocks
}

/**
 * 纯 TS 轻量 `.pptx` 文本、表格与演讲备注提取（`parseZipSelected` 跳过 `ppt/media/` 大图，支持最高 200 MB）。
 */
export function extractPptxBufferToMarkdown(buf: Buffer): ExtractOoxmlMarkdownResult {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { ok: false, error: '文件为空，无法解析 .pptx' }
  }
  if (buf.length > MAX_OOXML_TEXT_BYTES) {
    return { ok: false, error: `文件超过 200MB 上限（当前 ${buf.length} 字节）` }
  }
  if (buf.length < 4 || !buf.subarray(0, 4).equals(ZIP_MAGIC)) {
    return { ok: false, error: '该文件不是合法的 .pptx（缺少 ZIP 魔数头）' }
  }

  let entries: Map<string, Buffer>
  try {
    entries = parseZipSelected(buf, (name) => {
      const lower = name.toLowerCase()
      return /^ppt\/slides\/slide\d+\.xml$/.test(lower)
        || /^ppt\/notesslides\/notesslide\d+\.xml$/.test(lower)
    })
  } catch (e) {
    return { ok: false, error: '解析 .pptx ZIP 容器失败：' + (e instanceof Error ? e.message : String(e)) }
  }

  const slides: Array<{ num: number; buf: Buffer }> = []
  const notesByNum = new Map<number, Buffer>()
  for (const [key, data] of entries) {
    const slideM = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(key)
    if (slideM != null) {
      slides.push({ num: Number.parseInt(slideM[1], 10), buf: data })
      continue
    }
    const noteM = /^ppt\/notesslides\/notesslide(\d+)\.xml$/i.exec(key)
    if (noteM != null) {
      notesByNum.set(Number.parseInt(noteM[1], 10), data)
    }
  }
  if (slides.length === 0) {
    return { ok: false, error: '不是合法的 .pptx（未找到任何 ppt/slides/slide*.xml 幻灯片）' }
  }

  slides.sort((a, b) => a.num - b.num)
  const sections: string[] = []
  for (const slide of slides) {
    const slideBlocks = extractPptxSlideBlocks(slide.buf.toString('utf8'))
    const noteBuf = notesByNum.get(slide.num)
    let noteText = ''
    if (noteBuf != null) {
      const noteLines = extractPptxSlideBlocks(noteBuf.toString('utf8'))
        .filter((line) => line !== String(slide.num))
      noteText = noteLines.join('\n').trim()
    }
    const pageLines: string[] = [`## 第 ${slide.num} 页`]
    if (slideBlocks.length > 0) {
      pageLines.push(...slideBlocks)
    } else {
      pageLines.push('（该页无可提取文本）')
    }
    if (noteText !== '') {
      pageLines.push(`> 演讲备注：${noteText.replace(/\n+/g, ' ')}`)
    }
    sections.push(pageLines.join('\n\n'))
  }

  const text = sections.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
  return { ok: true, text, warnings: [] }
}

export function extractPptxTextToMarkdown(filePath: string): ExtractOoxmlMarkdownResult {
  try {
    if (!existsSync(filePath)) return { ok: false, error: '文件不存在：' + filePath }
    const st = statSync(filePath)
    if (!st.isFile()) return { ok: false, error: '目标路径不是文件：' + filePath }
    if (st.size <= 0) return { ok: false, error: '文件是空的：' + filePath }
    if (st.size > MAX_OOXML_TEXT_BYTES) {
      return { ok: false, error: `文件超过 200MB 上限（当前 ${st.size} 字节）` }
    }
    return extractPptxBufferToMarkdown(readFileSync(filePath))
  } catch (e) {
    return { ok: false, error: '读取 .pptx 文件失败：' + (e instanceof Error ? e.message : String(e)) }
  }
}
