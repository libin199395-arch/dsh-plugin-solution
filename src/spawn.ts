/**
 * 起进程的最小接口（2026-11-25，从 `assemble.ts` 抽出）。
 *
 * 合稿脚本 / 完工校验 / 脚本段 / 转换器都只需要「给命令、参数、cwd，拿回 exit/stdout/stderr」；
 * 生产绑真 spawn，测试注入假实现。类型放 core 层，避免各层为了一个签名反向依赖 docout。
 */
export interface SpawnResult {
  code: number
  stdout: string
  stderr: string
}

export type SpawnFn = (command: string, args: string[], cwd: string) => Promise<SpawnResult>
