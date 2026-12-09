import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

let logFile = ''

export function initLogger(repoRoot: string): void {
  const dir = join(repoRoot, 'logs')
  mkdirSync(dir, { recursive: true })
  logFile = join(dir, 'bot.log')
}

export function log(line: string): void {
  const stamped = `${new Date().toISOString()} ${line}`
  console.log(stamped)
  if (logFile) appendFileSync(logFile, stamped + '\n', 'utf8')
}
