/**
 * 系统剪贴板读取（宿主侧 PowerShell）—— 只负责「拼脚本 / 解析输出 / 按退出码分流」。
 *
 * 为什么要单独一层：
 *  1. 旧实现只调 `GetFileDropList()` 且只看 stdout，`r.code !== 0`（权限被拒）也被说成
 *     「剪贴板里没有文件」，把故障误诊成用户没复制（调研 §4.2 / §⑧-12）。
 *  2. 剪贴板有三种形态：文件列表 / 位图 / 文本。三者必须分流：位图要落成 PNG，
 *     文本要逐行认路径，全空才是真的空。
 *  3. 脚本走 `-Command` 传参，路径用 base64 传进去，整段命令保持 ASCII——
 *     避免中文路径在 PowerShell 编码上踩坑（.ps1 用 GBK 读源码是另一个坑）。
 *
 * 本模块不 spawn、不落盘，纯字符串进 / 纯结构出，便于单测。
 */

/** 剪贴板的四种形态（error 是"读不到"，与"空"必须分开）。 */
export type ClipboardForm = 'files' | 'image' | 'text' | 'empty' | 'error'

/** 脚本回给我们的原始结果（ConvertTo-Json 的形状）。 */
export interface ClipboardRaw {
  form?: unknown
  paths?: unknown
  text?: unknown
  png?: unknown
  message?: unknown
}

/** 一次 spawn 的结果（与 SpawnFn 的返回同形）。 */
export interface ClipboardRun {
  code: number
  stdout: string
  stderr: string
}

/** 分流后的结论。ok=false 时 error 是给人看的真实原因。 */
export interface ClipboardOutcome {
  ok: boolean
  form: ClipboardForm
  /** 文件形态：剪贴板里的绝对路径（目录也原样带出，由导入侧展开） */
  paths: string[]
  /** 文本形态：原始文字 */
  text: string
  /** 位图形态：已落盘的 PNG 绝对路径 */
  pngPath: string
  /** ok=false 时的真实原因（含退出码 / stderr 摘要） */
  error: string
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : '')
const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x ?? '')).filter((x) => x.trim() !== '') : [])

/** 单行/多行输出里抠出最后一个含花括号的 JSON 对象（PowerShell 可能混入杂项输出）。 */
export function extractJson(out: string): ClipboardRaw | null {
  const lines = out.split(/\r?\n/).map((x) => x.trim()).filter((x) => x !== '')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    if (!line.startsWith('{')) continue
    try {
      const v = JSON.parse(line) as unknown
      if (v != null && typeof v === 'object') return v as ClipboardRaw
    } catch { /* 不是 JSON，继续往前找 */ }
  }
  // 兜底：整段里第一个 { 到最后一个 }（多行 JSON）
  const a = out.indexOf('{')
  const b = out.lastIndexOf('}')
  if (a >= 0 && b > a) {
    try {
      const v = JSON.parse(out.slice(a, b + 1)) as unknown
      if (v != null && typeof v === 'object') return v as ClipboardRaw
    } catch { /* 放弃 */ }
  }
  return null
}

/** 截断尾部文本，错误信息里别塞整屏日志。 */
const tail = (s: string, n = 300): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length <= n ? t : '…' + t.slice(t.length - n)
}

/**
 * 生成读剪贴板的 PowerShell 脚本（ASCII-only，中文路径经 base64 传入）。
 * @param pngPath 位图落盘的绝对路径；不传则位图形态只报"有图但没地方放"。
 */
export function clipboardScript(pngPath?: string): string {
  const b64 = pngPath == null || pngPath === '' ? '' : Buffer.from(pngPath, 'utf8').toString('base64')
  return [
    "$ErrorActionPreference='Stop'",
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
    "$out=[pscustomobject]@{form='empty';paths=@();text='';png='';message=''}",
    'try {',
    '  Add-Type -AssemblyName System.Windows.Forms',
    '  Add-Type -AssemblyName System.Drawing',
    // 三种形态按优先级分流：文件 > 位图 > 文本（与调研 §4.2 一致）
    '  if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {',
    '    $items=@([System.Windows.Forms.Clipboard]::GetFileDropList())',
    "    if ($items.Count -gt 0) { $out.form='files'; $out.paths=@($items | ForEach-Object { [string]$_ }) }",
    '  }',
    "  if ($out.form -eq 'empty' -and [System.Windows.Forms.Clipboard]::ContainsImage()) {",
    '    $img=[System.Windows.Forms.Clipboard]::GetImage()',
    '    if ($img -ne $null) {',
    '      $target=[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String(\'' + b64 + '\'))',
    "      if ($target -ne '') { $img.Save($target,[System.Drawing.Imaging.ImageFormat]::Png); $out.form='image'; $out.png=$target }",
    '      $img.Dispose()',
    '    }',
    '  }',
    "  if ($out.form -eq 'empty' -and [System.Windows.Forms.Clipboard]::ContainsText()) {",
    '    $t=[System.Windows.Forms.Clipboard]::GetText()',
    "    if ($t -ne $null -and $t.Trim() -ne '') { $out.form='text'; $out.text=$t }",
    '  }',
    '} catch {',
    "  $out.form='error'",
    '  $out.message=$_.Exception.Message',
    '}',
    '$out | ConvertTo-Json -Compress',
  ].join('\n')
}

/**
 * 把一次 spawn 的结果分流成结论。
 *
 * 分流顺序（顺序本身就是修复点，别调换）：
 *  1. `code !== 0` → 读不到（把退出码 + stderr 原样回给前端）；
 *  2. 解析不出 JSON → 读不到（把 stdout/stderr 摘要回给前端）；
 *  3. `form=error` → 读不到（PowerShell 抓到的异常消息，通常是「剪贴板被占用/权限被拒」）；
 *  4. `form=empty` 但 stderr 非空 → 读不到（**不能**说"没有文件"）；
 *  5. 形态齐备 → 按形态返回。
 */
export function classifyClipboard(run: ClipboardRun): ClipboardOutcome {
  const stderr = String(run.stderr ?? '')
  const stdout = String(run.stdout ?? '')
  const fail = (error: string): ClipboardOutcome => ({ ok: false, form: 'error', paths: [], text: '', pngPath: '', error })
  if (run.code !== 0) {
    return fail('读不到剪贴板（powershell 退出码 ' + String(run.code) + '）' + (stderr.trim() === '' ? '' : '：' + tail(stderr)) + '。若是权限/完整性被拒，请改用「从路径导入」或把文件放进「素材库」。')
  }
  const raw = extractJson(stdout)
  if (raw == null) {
    return fail('读剪贴板没有返回结果' + (stderr.trim() === '' ? '' : '（stderr：' + tail(stderr) + '）') + (stdout.trim() === '' ? '' : '（stdout：' + tail(stdout) + '）') + '。')
  }
  const form = asString(raw.form)
  if (form === 'error') {
    const msg = asString(raw.message).trim()
    return fail('读不到剪贴板：' + (msg === '' ? 'PowerShell 未给出原因' : msg) + (stderr.trim() === '' ? '' : '（stderr：' + tail(stderr) + '）') + '。剪贴板可能正在被别的程序占用，或宿主进程权限不足。')
  }
  if (form === 'files') {
    const paths = asList(raw.paths)
    if (paths.length === 0) return fail('剪贴板里的文件列表是空的。先在资源管理器里选中文件按 Ctrl+C，再点这里。')
    return { ok: true, form: 'files', paths, text: '', pngPath: '', error: '' }
  }
  if (form === 'image') {
    const png = asString(raw.png)
    if (png === '') return fail('剪贴板里是图片，但没能存成 PNG（落盘路径无效或磁盘不可写）。')
    return { ok: true, form: 'image', paths: [png], text: '', pngPath: png, error: '' }
  }
  if (form === 'text') {
    const text = asString(raw.text)
    if (text.trim() === '') return fail('剪贴板里的文字是空的。')
    return { ok: true, form: 'text', paths: [], text, pngPath: '', error: '' }
  }
  if (stderr.trim() !== '') {
    return fail('读不到剪贴板（stderr：' + tail(stderr) + '）。')
  }
  return fail('剪贴板是空的：没有文件、没有图片、也没有文字。先在资源管理器里选中文件按 Ctrl+C，或截图后重试。')
}

/**
 * 文本形态里逐行认「绝对路径」：存在且是文件的收下，其余当补充说明。
 * 目录也会被收下（由导入侧展开一层）。
 */
export function splitTextPaths(text: string): { paths: string[]; rest: string[] } {
  const paths: string[] = []
  const rest: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^"|"$/g, '')
    if (line === '') continue
    // Windows 盘符路径 / UNC 路径才算路径；其余进"补充说明"
    if (/^[A-Za-z]:[\\/]/.test(line) || /^\\\\/.test(line)) paths.push(line)
    else rest.push(line)
  }
  return { paths, rest }
}
