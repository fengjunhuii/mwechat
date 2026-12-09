import { closeSync, openSync, utimesSync } from 'node:fs'
import { join } from 'node:path'

/** 每 30 秒 touch 心跳文件（watchdog 判活依据，规格 §5.2）。返回停止函数。 */
export function startHeartbeat(dataDir: string, intervalMs = 30_000): () => void {
  const path = join(dataDir, 'heartbeat')
  const touch = () => {
    const now = new Date()
    try {
      utimesSync(path, now, now)
    } catch {
      closeSync(openSync(path, 'w'))
      utimesSync(path, now, now)
    }
  }
  touch()
  const timer = setInterval(touch, intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
