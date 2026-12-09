import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 轻量 .env 加载（KEY=VALUE 行，# 注释；不覆盖已存在的环境变量）。 */
export function loadDotEnv(repoRoot: string): void {
  const path = join(repoRoot, '.env')
  if (!existsSync(path)) return
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/gu, '')
    if (!(key in process.env)) process.env[key] = value
  }
}
