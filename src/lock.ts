import { openSync, readFileSync, rmSync, existsSync, statSync, writeSync, closeSync } from 'node:fs'
import { join } from 'node:path'

export const LOCK_FILENAME = 'service.lock'

export interface LockHandle {
  release: () => void
}

export class LockHeldError extends Error {
  constructor(readonly holderDetail: string) {
    super(`服务锁已被持有：${holderDetail}`)
  }
}

/** 服务数据目录下的心跳文件（watchdog 判活依据，规格 §5.2）。 */
export const HEARTBEAT_FILENAME = 'heartbeat'

/**
 * 原子防双开（规格 §6）：O_CREAT|O_EXCL 独占创建 data/service.lock。
 * 第二实例抛 LockHeldError（M1 验收 A-6：exit 2）。
 * v1.3 强化：锁持有者已死 → 自动清锁接管（防强杀残留锁永久阻塞）；
 * 持有者存活 → 照旧拒绝。
 */
export function acquireServiceLock(dataDir: string): LockHandle {
  const path = join(dataDir, LOCK_FILENAME)
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd: number
    try {
      fd = openSync(path, 'wx')
    } catch {
      const holder = readHolder(path)
      if (holder && typeof holder.pid === 'number' && isPidAlive(holder.pid)) throw new LockHeldError(describeHolder(path))
      // 持有者已死：清除残留锁重取（规格承接的「死锁自清」）
      rmSync(path)
      continue
    }
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() }))
    } finally {
      closeSync(fd)
    }
    return {
      release: () => {
        if (existsSync(path)) rmSync(path)
      },
    }
  }
  throw new LockHeldError('锁重试两次仍失败')
}

interface LockContent {
  pid?: number
  started_at?: string
}

function readHolder(path: string): LockContent | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as LockContent
  } catch {
    return null
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function describeHolder(path: string): string {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { pid?: number; started_at?: string }
    return `PID=${raw.pid ?? '?'} 启动于 ${raw.started_at ?? '?'}`
  } catch {
    return '锁文件存在但无法解析'
  }
}

/** watchdog 用：心跳文件距今秒数；文件不存在返回 Infinity。 */
export function heartbeatAgeSeconds(dataDir: string): number {
  const hb = join(dataDir, HEARTBEAT_FILENAME)
  if (!existsSync(hb)) return Number.POSITIVE_INFINITY
  return (Date.now() - statSync(hb).mtimeMs) / 1000
}
