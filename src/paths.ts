import { dirname, join } from 'node:path'

export type RunMode = 'exe' | 'dev'

export interface ResolveRepoRootOpts {
  isSea: boolean
  execPath: string
  /** dev 模式下脚本所在目录（src/ 或 dist/），数据根取其上级。 */
  moduleDir: string
  /** WEKB_REPO_ROOT：测试/高级覆盖（规格 06 §2），空串视为未设置。 */
  envOverride?: string | undefined
}

export function resolveRepoRoot(opts: ResolveRepoRootOpts): string {
  if (opts.envOverride) return opts.envOverride
  if (opts.isSea) return dirname(opts.execPath)
  return dirname(opts.moduleDir)
}

export interface PathsPayloadOpts {
  mode: RunMode
  execPath: string
  root: string
  mobsidianRoot: string
  port: number
}

export interface PathsPayload {
  mode: RunMode
  /** 仅 mode='exe' 时存在（EXE 绝对路径）。 */
  exe_path?: string
  root: string
  config: string
  env: string
  data: string
  logs: string
  kb_root: string
  console_url: string
}

export function buildPathsPayload(opts: PathsPayloadOpts): PathsPayload {
  const payload: PathsPayload = {
    mode: opts.mode,
    root: opts.root,
    config: join(opts.root, 'config.yaml'),
    env: join(opts.root, '.env'),
    data: join(opts.root, 'data'),
    logs: join(opts.root, 'logs'),
    kb_root: opts.mobsidianRoot,
    console_url: `http://127.0.0.1:${opts.port}`,
  }
  if (opts.mode === 'exe') payload.exe_path = opts.execPath
  return payload
}
