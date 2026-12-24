/**
 * 纯 TypeScript 轻量 `.pdf` 文本层提取与扫描件识别模块（core 层，零外部依赖，兼容鸿蒙 DSHM）。
 *
 * 能力边界：
 *  - 仅使用 Node 内置 `node:fs` / `node:zlib`（`inflateSync` / `inflateRawSync`）；
 *  - 支持未压缩流、`/FlateDecode` 流与 PDF 1.5+ `/Type /ObjStm` 对象流；
 *  - 解析页面 `ToUnicode` CMap（`beginbfchar` / `beginbfrange`）映射中文与 Unicode 字符；
 *  - 解析 `BT ... ET` 中的 `Tj` / `TJ` / `'` / `"` 文本算子与 UTF-16BE 字符串，按页汇总为 `## 第 N 页`；
 *  - 自动识别加密 PDF（报错提示解除密码）与扫描图片件（文本层极少且含 `/Subtype /Image` 时返回清晰提示）。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { inflateRawSync, inflateSync } from 'node:zlib'

export const MAX_PDF_BYTES = 30 * 1024 * 1024

export const PDF_SCAN_WARNING = '检测到该 PDF 疑似扫描图片件或自定义加密字库，文本层可提取内容极少，建议转为文字版/截图或粘贴关键段落'

export interface ParsedPdfPage {
  page: number
  text: string
}

export interface ParsedPdfResult {
  ok: true
  pageCount: number
  pages: ParsedPdfPage[]
  text: string
  isLikelyScanned: boolean
  warnings: string[]
}

export interface ParsedPdfFailure {
  ok: false
  error: string
}

export type ParsePdfResult = ParsedPdfResult | ParsedPdfFailure

export interface PdfIndirectObj {
  id: number
  gen: number
  body: string
  streamRaw?: Buffer
}

interface CMapTable {
  /** 1-byte code -> unicode string */
  oneByte: Map<number, string>
  /** 2-byte big-endian code -> unicode string */
  twoByte: Map<number, string>
}

function inflatePdfStream(raw: Buffer): Buffer | null {
  try {
    return inflateSync(raw)
  } catch {
    try {
      return inflateRawSync(raw)
    } catch {
      // 去掉前后偶发空白再试一次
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

export function decodePdfStreamIfNeeded(obj: PdfIndirectObj): Buffer | null {
  if (obj.streamRaw == null) return null
  if (/\/Filter\b[\s\S]{0,120}\/(?:FlateDecode|Fl)\b/.test(obj.body)) {
    return inflatePdfStream(obj.streamRaw)
  }
  // 其他未知压缩过滤器（如 DCTDecode 图片）不做文本解码
  if (/\/Filter\b/.test(obj.body) && !/\/Filter\s*\[\s*\]/.test(obj.body)) {
    return null
  }
  return obj.streamRaw
}

export function parsePdfIndirectObjects(buf: Buffer): Map<number, PdfIndirectObj> {
  const latin = buf.toString('latin1')
  const objs = new Map<number, PdfIndirectObj>()
  const indirectLenStreams: Array<{ id: number; lenObjId: number; dataStart: number }> = []
  const objRe = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b/g
  let m: RegExpExecArray | null

  while ((m = objRe.exec(latin)) != null) {
    const id = Number(m[1])
    const gen = Number(m[2])
    const bodyStart = m.index + m[0].length
    const endObjPos = latin.indexOf('endobj', bodyStart)
    if (endObjPos < 0) break

    // 检查是否包含 stream...endstream（可能比第一个 endobj 更长，按 /Length 或 endstream 界定）
    const sliceBeforeEnd = latin.slice(bodyStart, Math.min(latin.length, bodyStart + 4096))
    const streamRel = /\bstream(?:\r\n|\n|\r)/.exec(sliceBeforeEnd)
    const firstStreamAbs = streamRel != null ? bodyStart + streamRel.index : -1
    if (firstStreamAbs >= 0 && firstStreamAbs < endObjPos) {
      const dictPart = latin.slice(bodyStart, firstStreamAbs)
      const dataStart = firstStreamAbs + streamRel![0].length
      let streamEnd = -1
      const lenMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dictPart)
      if (lenMatch != null) {
        const declaredLen = Number(lenMatch[1])
        if (declaredLen >= 0 && dataStart + declaredLen <= buf.length) {
          const probe = latin.slice(dataStart + declaredLen, Math.min(latin.length, dataStart + declaredLen + 32))
          if (/^\s*endstream\b/.test(probe)) {
            streamEnd = dataStart + declaredLen
          }
        }
      } else {
        const indirectLenMatch = /\/Length\s+(\d+)\s+\d+\s+R\b/.exec(dictPart)
        if (indirectLenMatch != null) {
          indirectLenStreams.push({ id, lenObjId: Number(indirectLenMatch[1]), dataStart })
        }
      }
      if (streamEnd < 0) {
        streamEnd = latin.indexOf('endstream', dataStart)
        if (streamEnd > dataStart && buf[streamEnd - 1] === 0x0a) streamEnd -= 1
        if (streamEnd > dataStart && buf[streamEnd - 1] === 0x0d) streamEnd -= 1
      }
      if (streamEnd >= dataStart) {
        const realEndObj = latin.indexOf('endobj', streamEnd)
        objs.set(id, {
          id,
          gen,
          body: dictPart,
          streamRaw: buf.subarray(dataStart, streamEnd),
        })
        if (realEndObj >= 0) objRe.lastIndex = realEndObj + 6
        continue
      }
    }

    objs.set(id, { id, gen, body: latin.slice(bodyStart, endObjPos) })
    objRe.lastIndex = endObjPos + 6
  }

  // 解析 PDF 1.5+ 压缩对象流（/Type /ObjStm）
  for (const obj of [...objs.values()]) {
    if (!/\/Type\s*\/ObjStm\b/.test(obj.body) || obj.streamRaw == null) continue
    const decoded = decodePdfStreamIfNeeded(obj)
    if (decoded == null) continue
    const nMatch = /\/N\s+(\d+)/.exec(obj.body)
    const firstMatch = /\/First\s+(\d+)/.exec(obj.body)
    if (nMatch == null || firstMatch == null) continue
    const count = Number(nMatch[1])
    const first = Number(firstMatch[1])
    if (count <= 0 || first <= 0 || first > decoded.length) continue
    const headerStr = decoded.subarray(0, first).toString('latin1')
    const nums = headerStr.trim().split(/\s+/).map((x) => Number(x))
    for (let i = 0; i < count && i * 2 + 1 < nums.length; i += 1) {
      const subId = nums[i * 2]
      const relOff = nums[i * 2 + 1]
      const nextOff = i + 1 < count && (i + 1) * 2 + 1 < nums.length ? nums[(i + 1) * 2 + 1] : decoded.length - first
      if (!Number.isFinite(subId) || !Number.isFinite(relOff) || objs.has(subId)) continue
      const start = first + relOff
      const end = Math.min(decoded.length, first + nextOff)
      if (start >= first && end > start) {
        objs.set(subId, { id: subId, gen: 0, body: decoded.subarray(start, end).toString('latin1') })
      }
    }
  }

  // 二次校正采用间接长度引用 `/Length N 0 R` 的流切片（防止流末尾空白偏差或流内偶发 endstream 字节）
  for (const item of indirectLenStreams) {
    const target = objs.get(item.id)
    const lenObj = objs.get(item.lenObjId)
    if (target == null || lenObj == null) continue
    const numMatch = /^\s*(\d+)\s*$/.exec(lenObj.body)
    if (numMatch == null) continue
    const declaredLen = Number(numMatch[1])
    if (!Number.isFinite(declaredLen) || declaredLen < 0 || item.dataStart + declaredLen > buf.length) continue
    const probe = latin.slice(item.dataStart + declaredLen, Math.min(latin.length, item.dataStart + declaredLen + 32))
    if (/^\s*endstream\b/.test(probe)) {
      target.streamRaw = buf.subarray(item.dataStart, item.dataStart + declaredLen)
    }
  }

  return objs
}

function decodeHexToUnicode(hex: string): string {
  const clean = hex.replace(/\s+/g, '')
  if (clean.length === 0) return ''
  const padded = clean.length % 2 === 1 ? clean + '0' : clean
  if (padded.length === 2) {
    return String.fromCharCode(parseInt(padded, 16))
  }
  const codes: number[] = []
  for (let i = 0; i + 4 <= padded.length; i += 4) {
    codes.push(parseInt(padded.slice(i, i + 4), 16))
  }
  return String.fromCharCode(...codes)
}

function parseToUnicodeCMap(cmapText: string): CMapTable {
  const oneByte = new Map<number, string>()
  const twoByte = new Map<number, string>()

  const put = (srcHex: string, dst: string): void => {
    const clean = srcHex.replace(/\s+/g, '')
    if (clean.length === 0 || dst === '') return
    const code = parseInt(clean, 16)
    if (!Number.isFinite(code)) return
    if (clean.length <= 2) oneByte.set(code, dst)
    else twoByte.set(code, dst)
  }

  // beginbfchar ... endbfchar
  const bfCharRe = /beginbfchar([\s\S]*?)endbfchar/g
  let cm: RegExpExecArray | null
  while ((cm = bfCharRe.exec(cmapText)) != null) {
    const pairRe = /<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]+)>/g
    let pm: RegExpExecArray | null
    while ((pm = pairRe.exec(cm[1])) != null) {
      put(pm[1], decodeHexToUnicode(pm[2]))
    }
  }

  // beginbfrange ... endbfrange
  const bfRangeRe = /beginbfrange([\s\S]*?)endbfrange/g
  let rm: RegExpExecArray | null
  while ((rm = bfRangeRe.exec(cmapText)) != null) {
    const block = rm[1]
    // 形式 1：<start> <end> <dstStart>
    const simpleRe = /<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]+)>/g
    let sm: RegExpExecArray | null
    while ((sm = simpleRe.exec(block)) != null) {
      const sHex = sm[1].replace(/\s+/g, '')
      const eHex = sm[2].replace(/\s+/g, '')
      const dHex = sm[3].replace(/\s+/g, '')
      const sCode = parseInt(sHex, 16)
      const eCode = parseInt(eHex, 16)
      if (!Number.isFinite(sCode) || !Number.isFinite(eCode) || eCode < sCode || eCode - sCode > 4096) continue
      const isTwo = sHex.length > 2
      if (dHex.length <= 4) {
        const dBase = parseInt(dHex, 16)
        for (let c = sCode; c <= eCode; c += 1) {
          const mapped = String.fromCharCode(dBase + (c - sCode))
          if (isTwo) twoByte.set(c, mapped)
          else oneByte.set(c, mapped)
        }
      } else {
        const prefix = decodeHexToUnicode(dHex.slice(0, dHex.length - 4))
        const lastBase = parseInt(dHex.slice(dHex.length - 4), 16)
        for (let c = sCode; c <= eCode; c += 1) {
          const mapped = prefix + String.fromCharCode(lastBase + (c - sCode))
          if (isTwo) twoByte.set(c, mapped)
          else oneByte.set(c, mapped)
        }
      }
    }

    // 形式 2：<start> <end> [ <dst1> <dst2> ... ]
    const arrRe = /<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]+)>\s*\[([\s\S]*?)\]/g
    let am: RegExpExecArray | null
    while ((am = arrRe.exec(block)) != null) {
      const sHex = am[1].replace(/\s+/g, '')
      const eHex = am[2].replace(/\s+/g, '')
      const sCode = parseInt(sHex, 16)
      const eCode = parseInt(eHex, 16)
      if (!Number.isFinite(sCode) || !Number.isFinite(eCode) || eCode < sCode || eCode - sCode > 4096) continue
      const isTwo = sHex.length > 2
      const itemRe = /<([0-9a-fA-F\s]+)>/g
      let im: RegExpExecArray | null
      let idx = 0
      while ((im = itemRe.exec(am[3])) != null && sCode + idx <= eCode) {
        const mapped = decodeHexToUnicode(im[1])
        if (isTwo) twoByte.set(sCode + idx, mapped)
        else oneByte.set(sCode + idx, mapped)
        idx += 1
      }
    }
  }

  return { oneByte, twoByte }
}

function mergeCMaps(maps: readonly CMapTable[]): CMapTable {
  const oneByte = new Map<number, string>()
  const twoByte = new Map<number, string>()
  for (const m of maps) {
    for (const [k, v] of m.oneByte.entries()) if (!oneByte.has(k)) oneByte.set(k, v)
    for (const [k, v] of m.twoByte.entries()) if (!twoByte.has(k)) twoByte.set(k, v)
  }
  return { oneByte, twoByte }
}

function decodePdfStringBytes(bytes: Uint8Array, cmap?: CMapTable, fallback?: CMapTable): string {
  if (bytes.length === 0) return ''
  // UTF-16BE BOM (FE FF)
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const chars: string[] = []
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      chars.push(String.fromCharCode((bytes[i] << 8) | bytes[i + 1]))
    }
    return chars.join('')
  }

  const active = cmap ?? fallback
  if (active != null && (active.twoByte.size > 0 || active.oneByte.size > 0)) {
    const out: string[] = []
    if (active.twoByte.size > 0 && bytes.length >= 2 && bytes.length % 2 === 0) {
      let twoHits = 0
      const twoOut: string[] = []
      for (let i = 0; i + 1 < bytes.length; i += 2) {
        const code = (bytes[i] << 8) | bytes[i + 1]
        const hit = active.twoByte.get(code)
        if (hit != null) {
          twoOut.push(hit)
          twoHits += 1
        } else if (active.oneByte.has(bytes[i]) || active.oneByte.has(bytes[i + 1])) {
          twoOut.push((active.oneByte.get(bytes[i]) ?? '') + (active.oneByte.get(bytes[i + 1]) ?? ''))
        } else if (code >= 0x20 && code <= 0x7e) {
          twoOut.push(String.fromCharCode(code))
        }
      }
      if (twoHits > 0) return twoOut.join('')
    }
    let oneHits = 0
    for (let i = 0; i < bytes.length; i += 1) {
      const b = bytes[i]
      const hit = active.oneByte.get(b)
      if (hit != null) {
        out.push(hit)
        oneHits += 1
      } else if (b >= 0x20 && b <= 0x7e) {
        out.push(String.fromCharCode(b))
      } else if (b === 0x09 || b === 0x0a || b === 0x0d) {
        out.push(String.fromCharCode(b))
      }
    }
    if (oneHits > 0) return out.join('')
  }

  // 纯 ASCII / Latin-1 回退
  const out: string[] = []
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]
    if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) {
      out.push(String.fromCharCode(b))
    } else if (b >= 0xa0) {
      out.push(String.fromCharCode(b))
    }
  }
  return out.join('')
}

/* ---------------- 内容流词法分析与算子执行 ---------------- */

type PdfToken =
  | { kind: 'str'; bytes: Uint8Array }
  | { kind: 'name'; value: string }
  | { kind: 'num'; value: number }
  | { kind: 'array'; items: PdfToken[] }
  | { kind: 'op'; value: string }

function parseLiteralStringBytes(src: string, start: number): { bytes: Uint8Array; end: number } {
  // start 指向 '('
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
      else if (esc === '(' || esc === ')' || esc === '\\') { out.push(esc.charCodeAt(0)); i += 1 }
      else if (esc === '\r') { i += (src[i + 1] === '\n' ? 2 : 1) }
      else if (esc === '\n') { i += 1 }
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
  return { bytes: new Uint8Array(out), end: i }
}

function parseHexStringBytes(src: string, start: number): { bytes: Uint8Array; end: number } {
  const close = src.indexOf('>', start + 1)
  const end = close >= 0 ? close + 1 : src.length
  const hex = src.slice(start + 1, close >= 0 ? close : src.length).replace(/\s+/g, '')
  const padded = hex.length % 2 === 1 ? hex + '0' : hex
  const out = new Uint8Array(Math.floor(padded.length / 2))
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0
  }
  return { bytes: out, end }
}

function tokenizeContentStream(src: string): PdfToken[] {
  const tokens: PdfToken[] = []
  const stack: PdfToken[][] = [tokens]
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]
    if (ch <= ' ') { i += 1; continue }
    if (ch === '%') {
      const nl = src.indexOf('\n', i)
      i = nl >= 0 ? nl + 1 : n
      continue
    }
    if (ch === '(') {
      const lit = parseLiteralStringBytes(src, i)
      stack[stack.length - 1].push({ kind: 'str', bytes: lit.bytes })
      i = lit.end
      continue
    }
    if (ch === '<') {
      if (src[i + 1] === '<') {
        // 字典开头 <<，跳过
        i += 2
        continue
      }
      const hex = parseHexStringBytes(src, i)
      stack[stack.length - 1].push({ kind: 'str', bytes: hex.bytes })
      i = hex.end
      continue
    }
    if (ch === '>' && src[i + 1] === '>') {
      i += 2
      continue
    }
    if (ch === '[') {
      const arr: PdfToken[] = []
      stack[stack.length - 1].push({ kind: 'array', items: arr })
      stack.push(arr)
      i += 1
      continue
    }
    if (ch === ']') {
      if (stack.length > 1) stack.pop()
      i += 1
      continue
    }
    if (ch === '/') {
      let j = i + 1
      while (j < n && src[j] > ' ' && !'()<>[]{}/%'.includes(src[j])) j += 1
      stack[stack.length - 1].push({ kind: 'name', value: src.slice(i + 1, j) })
      i = j
      continue
    }
    // 数字或算子
    let j = i
    while (j < n && src[j] > ' ' && !'()<>[]{}/%'.includes(src[j])) j += 1
    const word = src.slice(i, j)
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      stack[stack.length - 1].push({ kind: 'num', value: Number(word) })
    } else if (word !== '') {
      stack[stack.length - 1].push({ kind: 'op', value: word })
    }
    i = j
  }
  return tokens
}

function extractTextFromContentStream(
  contentStr: string,
  fontCMaps: ReadonlyMap<string, CMapTable>,
  fallbackCMap: CMapTable,
  xObjects?: ReadonlyMap<string, PdfIndirectObj>,
  objs?: ReadonlyMap<number, PdfIndirectObj>,
  depth = 0,
): string {
  const tokens = tokenizeContentStream(contentStr)
  const operands: PdfToken[] = []
  const chunks: string[] = []
  let inText = false
  let curFont = ''
  let lastY: number | null = null

  const emitNewline = (): void => {
    if (chunks.length > 0 && !chunks[chunks.length - 1].endsWith('\n')) {
      chunks.push('\n')
    }
  }

  for (const tok of tokens) {
    if (tok.kind !== 'op') {
      operands.push(tok)
      continue
    }
    const op = tok.value
    if (op === 'BT') {
      inText = true
      lastY = null
    } else if (op === 'ET') {
      inText = false
      emitNewline()
    } else if (op === 'Tf') {
      const nameTok = operands.length >= 2 ? operands[operands.length - 2] : undefined
      if (nameTok?.kind === 'name') curFont = nameTok.value
    } else if (op === 'Td' || op === 'TD') {
      const tyTok = operands.length >= 1 ? operands[operands.length - 1] : undefined
      if (tyTok?.kind === 'num' && Math.abs(tyTok.value) > 0.5) {
        emitNewline()
      }
    } else if (op === 'T*') {
      emitNewline()
    } else if (op === 'Tm') {
      const fTok = operands.length >= 1 ? operands[operands.length - 1] : undefined
      if (fTok?.kind === 'num') {
        if (lastY != null && Math.abs(fTok.value - lastY) > 1.5) emitNewline()
        lastY = fTok.value
      }
    } else if (op === 'Tj' && inText) {
      const strTok = operands[operands.length - 1]
      if (strTok?.kind === 'str') {
        const decoded = decodePdfStringBytes(strTok.bytes, fontCMaps.get(curFont), fallbackCMap)
        if (decoded !== '') chunks.push(decoded)
      }
    } else if (op === 'TJ' && inText) {
      const arrTok = operands[operands.length - 1]
      if (arrTok?.kind === 'array') {
        const cmap = fontCMaps.get(curFont)
        for (const item of arrTok.items) {
          if (item.kind === 'str') {
            const decoded = decodePdfStringBytes(item.bytes, cmap, fallbackCMap)
            if (decoded !== '') chunks.push(decoded)
          } else if (item.kind === 'num' && item.value < -150) {
            const prev = chunks.length > 0 ? chunks[chunks.length - 1] : ''
            if (prev !== '' && !/[\s\u4e00-\u9fff]$/.test(prev)) chunks.push(' ')
          }
        }
      }
    } else if ((op === "'" || op === '"') && inText) {
      emitNewline()
      const strTok = operands[operands.length - 1]
      if (strTok?.kind === 'str') {
        const decoded = decodePdfStringBytes(strTok.bytes, fontCMaps.get(curFont), fallbackCMap)
        if (decoded !== '') chunks.push(decoded)
      }
    } else if (op === 'Do' && depth < 4 && xObjects != null && objs != null) {
      const nameTok = operands[operands.length - 1]
      if (nameTok?.kind === 'name') {
        const xObj = xObjects.get(nameTok.value)
        if (xObj != null && /\/Subtype\s*\/Form\b/.test(xObj.body)) {
          const decoded = decodePdfStreamIfNeeded(xObj)
          if (decoded != null) {
            const sub = extractTextFromContentStream(
              decoded.toString('latin1'),
              fontCMaps,
              fallbackCMap,
              xObjects,
              objs,
              depth + 1,
            )
            if (sub !== '') {
              emitNewline()
              chunks.push(sub)
              emitNewline()
            }
          }
        }
      }
    }
    operands.length = 0
  }

  return chunks
    .join('')
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter((l) => l !== '')
    .join('\n')
    .trim()
}

/* ---------------- 资源与页面树解析 ---------------- */

export function extractPdfDictBlock(body: string, key: string): string {
  const re = new RegExp(`/${key}\\s*<<`, 'g')
  const m = re.exec(body)
  if (m == null) return ''
  let depth = 0
  let i = m.index + m[0].length - 2
  const start = i
  while (i + 1 < body.length) {
    if (body[i] === '<' && body[i + 1] === '<') { depth += 1; i += 2; continue }
    if (body[i] === '>' && body[i + 1] === '>') {
      depth -= 1
      i += 2
      if (depth === 0) return body.slice(start, i)
      continue
    }
    i += 1
  }
  return ''
}

function collectResources(
  resDict: string,
  objs: ReadonlyMap<number, PdfIndirectObj>,
  cmapCache: Map<number, CMapTable>,
): { fonts: Map<string, CMapTable>; xObjects: Map<string, PdfIndirectObj> } {
  const fonts = new Map<string, CMapTable>()
  const xObjects = new Map<string, PdfIndirectObj>()
  if (resDict === '') return { fonts, xObjects }

  // 1) /Font 字典（内联或间接引用）
  let fontDict = extractPdfDictBlock(resDict, 'Font')
  if (fontDict === '') {
    const fRef = /\/Font\s+(\d+)\s+\d+\s+R/.exec(resDict)
    if (fRef != null) fontDict = objs.get(Number(fRef[1]))?.body ?? ''
  }
  if (fontDict !== '') {
    const fEntryRe = /\/([A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g
    let fm: RegExpExecArray | null
    while ((fm = fEntryRe.exec(fontDict)) != null) {
      const fName = fm[1]
      const fObj = objs.get(Number(fm[2]))
      if (fObj == null) continue
      const tuRef = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(fObj.body)
      if (tuRef != null) {
        const tuId = Number(tuRef[1])
        let cm = cmapCache.get(tuId)
        if (cm == null) {
          const tuObj = objs.get(tuId)
          const tuBuf = tuObj != null ? decodePdfStreamIfNeeded(tuObj) : null
          cm = tuBuf != null ? parseToUnicodeCMap(tuBuf.toString('latin1')) : { oneByte: new Map(), twoByte: new Map() }
          cmapCache.set(tuId, cm)
        }
        fonts.set(fName, cm)
      }
    }
  }

  // 2) /XObject 字典
  let xDict = extractPdfDictBlock(resDict, 'XObject')
  if (xDict === '') {
    const xRef = /\/XObject\s+(\d+)\s+\d+\s+R/.exec(resDict)
    if (xRef != null) xDict = objs.get(Number(xRef[1]))?.body ?? ''
  }
  if (xDict !== '') {
    const xEntryRe = /\/([A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g
    let xm: RegExpExecArray | null
    while ((xm = xEntryRe.exec(xDict)) != null) {
      const xo = objs.get(Number(xm[2]))
      if (xo != null) xObjects.set(xm[1], xo)
    }
  }

  return { fonts, xObjects }
}

export function collectOrderedPdfPageIds(objs: ReadonlyMap<number, PdfIndirectObj>): number[] {
  const catalog = [...objs.values()].find((o) => /\/Type\s*\/Catalog\b/.test(o.body))
  const pagesRootRef = catalog != null ? /\/Pages\s+(\d+)\s+\d+\s+R/.exec(catalog.body) : null
  const out: number[] = []
  const visited = new Set<number>()

  const walk = (id: number): void => {
    if (visited.has(id)) return
    visited.add(id)
    const obj = objs.get(id)
    if (obj == null) return
    if (/\/Type\s*\/Pages\b/.test(obj.body)) {
      const kidsMatch = /\/Kids\s*\[([\s\S]*?)\]/.exec(obj.body)
      if (kidsMatch != null) {
        const refRe = /(\d+)\s+\d+\s+R/g
        let rm: RegExpExecArray | null
        while ((rm = refRe.exec(kidsMatch[1])) != null) walk(Number(rm[1]))
      }
      return
    }
    if (/\/Type\s*\/Page\b/.test(obj.body) && !/\/Type\s*\/Pages\b/.test(obj.body)) {
      out.push(id)
    }
  }

  if (pagesRootRef != null) walk(Number(pagesRootRef[1]))
  if (out.length === 0) {
    for (const o of [...objs.values()].sort((a, b) => a.id - b.id)) {
      if (/\/Type\s*\/Page\b/.test(o.body) && !/\/Type\s*\/Pages\b/.test(o.body)) {
        out.push(o.id)
      }
    }
  }
  return out
}

export function getPdfPageResourcesDict(pageObj: PdfIndirectObj, objs: ReadonlyMap<number, PdfIndirectObj>): string {
  let cur: PdfIndirectObj | undefined = pageObj
  const visited = new Set<number>()
  while (cur != null && !visited.has(cur.id)) {
    visited.add(cur.id)
    const inline = extractPdfDictBlock(cur.body, 'Resources')
    if (inline !== '') return inline
    const ref = /\/Resources\s+(\d+)\s+\d+\s+R/.exec(cur.body)
    if (ref != null) return objs.get(Number(ref[1]))?.body ?? ''
    const parentRef = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(cur.body)
    cur = parentRef != null ? objs.get(Number(parentRef[1])) : undefined
  }
  return ''
}

/* ---------------- 公开入口 ---------------- */

export function parsePdfBuffer(buf: Buffer, opts?: { maxBytes?: number }): ParsePdfResult {
  const maxBytes = typeof opts?.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : MAX_PDF_BYTES
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { ok: false, error: 'PDF 文件是空的' }
  }
  if (buf.length > maxBytes) {
    return { ok: false, error: `PDF 文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限（当前 ${buf.length} 字节）` }
  }
  const head = buf.subarray(0, Math.min(buf.length, 1024)).toString('latin1')
  if (!head.includes('%PDF-')) {
    return { ok: false, error: '该文件不是合法的 PDF（文件头缺少 %PDF- 标识）' }
  }
  const tail = buf.subarray(Math.max(0, buf.length - 4096)).toString('latin1')
  if (/\/Encrypt\s+(?:\d+\s+\d+\s+R|<<)/.test(tail)) {
    return { ok: false, error: '该 PDF 文件已设置加密保护，无法直接提取文字；请先解除密码保护后重试' }
  }

  const objs = parsePdfIndirectObjects(buf)
  if (objs.size === 0) {
    return { ok: false, error: '未能从该 PDF 解析出有效对象，文件可能已损坏' }
  }

  let hasImages = false
  const cmapCache = new Map<number, CMapTable>()
  const allCMaps: CMapTable[] = []
  for (const obj of objs.values()) {
    if (/\/Subtype\s*\/Image\b/.test(obj.body)) hasImages = true
    if (obj.streamRaw != null) {
      const dec = decodePdfStreamIfNeeded(obj)
      if (dec != null) {
        const s = dec.toString('latin1')
        if (s.includes('beginbfchar') || s.includes('beginbfrange')) {
          const cm = parseToUnicodeCMap(s)
          cmapCache.set(obj.id, cm)
          allCMaps.push(cm)
        }
      }
    }
  }
  const globalFallbackCMap = mergeCMaps(allCMaps)

  const pageIds = collectOrderedPdfPageIds(objs)
  const pages: ParsedPdfPage[] = []
  for (let idx = 0; idx < pageIds.length; idx += 1) {
    const pageObj = objs.get(pageIds[idx])
    if (pageObj == null) continue
    const resDict = getPdfPageResourcesDict(pageObj, objs)
    const { fonts, xObjects } = collectResources(resDict, objs, cmapCache)

    // 收集该页全部 /Contents 流
    const contentIds: number[] = []
    const singleRef = /\/Contents\s+(\d+)\s+\d+\s+R/.exec(pageObj.body)
    if (singleRef != null) {
      contentIds.push(Number(singleRef[1]))
    } else {
      const arrMatch = /\/Contents\s*\[([\s\S]*?)\]/.exec(pageObj.body)
      if (arrMatch != null) {
        const refRe = /(\d+)\s+\d+\s+R/g
        let rm: RegExpExecArray | null
        while ((rm = refRe.exec(arrMatch[1])) != null) contentIds.push(Number(rm[1]))
      }
    }

    const streamTexts: string[] = []
    for (const cid of contentIds) {
      const cObj = objs.get(cid)
      if (cObj == null) continue
      const dec = decodePdfStreamIfNeeded(cObj)
      if (dec != null) streamTexts.push(dec.toString('latin1'))
    }
    const pageText = streamTexts.length > 0
      ? extractTextFromContentStream(streamTexts.join('\n'), fonts, globalFallbackCMap, xObjects, objs)
      : ''
    pages.push({ page: idx + 1, text: pageText })
  }

  const nonWsChars = pages.reduce((sum, p) => sum + p.text.replace(/\s+/g, '').length, 0)
  const warnings: string[] = []
  const isLikelyScanned = nonWsChars < 30 && (hasImages || pages.length > 0)

  const pageBlocks = pages
    .filter((p) => p.text !== '')
    .map((p) => `## 第 ${p.page} 页\n\n${p.text}`)

  let text = pageBlocks.join('\n\n')
  if (isLikelyScanned) {
    warnings.push(PDF_SCAN_WARNING)
    text = text !== '' ? `${PDF_SCAN_WARNING}\n\n${text}` : PDF_SCAN_WARNING
  }

  return {
    ok: true,
    pageCount: pages.length,
    pages,
    text,
    isLikelyScanned,
    warnings,
  }
}

export function parsePdfFile(filePath: string, opts?: { maxBytes?: number }): ParsePdfResult {
  const maxBytes = typeof opts?.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : MAX_PDF_BYTES
  try {
    if (!existsSync(filePath)) return { ok: false, error: '文件不存在：' + filePath }
    const st = statSync(filePath)
    if (!st.isFile()) return { ok: false, error: '目标路径不是文件：' + filePath }
    if (st.size <= 0) return { ok: false, error: 'PDF 文件是空的：' + filePath }
    if (st.size > maxBytes) {
      return { ok: false, error: `PDF 文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限（当前 ${st.size} 字节）` }
    }
    const buf = readFileSync(filePath)
    return parsePdfBuffer(buf, { maxBytes })
  } catch (e) {
    return { ok: false, error: '读取 PDF 文件失败：' + (e instanceof Error ? e.message : String(e)) }
  }
}
