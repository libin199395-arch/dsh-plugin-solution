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

export const MAX_DOC_BYTES = 30 * 1024 * 1024
const MAX_DOCX_ZIP_SNIFF_BYTES = 200 * 1024 * 1024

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
