import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync, writeFileSync, utimesSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireServiceLock, heartbeatAgeSeconds, LOCK_FILENAME, HEARTBEAT_FILENAME, LockHeldError } from '../src/lock.js'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wekb-lock-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('acquireServiceLock', () => {
  it('首次获取成功且锁文件存在（A-6 前置）', () => {
    const lock = acquireServiceLock(dir)
    expect(existsSync(join(dir, LOCK_FILENAME))).toBe(true)
    lock.release()
  })

  it('第二实例抛 LockHeldError（规格 A-6：exit 2 的来源）', () => {
    const first = acquireServiceLock(dir)
    expect(() => acquireServiceLock(dir)).toThrow(LockHeldError)
    first.release()
  })

  it('释放后可重新获取', () => {
    const first = acquireServiceLock(dir)
    first.release()
    const second = acquireServiceLock(dir)
    second.release()
  })

  it('锁文件内容含 PID 与启动时间', () => {
    acquireServiceLock(dir)
    const raw = JSON.parse(readFileSync(join(dir, LOCK_FILENAME), 'utf8')) as { pid: number }
    expect(raw.pid).toBe(process.pid)
  })
})

describe('heartbeatAgeSeconds', () => {
  it('心跳文件不存在 → Infinity（watchdog 判死依据）', () => {
    expect(heartbeatAgeSeconds(dir)).toBe(Number.POSITIVE_INFINITY)
  })

  it('刚 touch 的心跳 → 接近 0', () => {
    writeFileSync(join(dir, HEARTBEAT_FILENAME), '')
    expect(heartbeatAgeSeconds(dir)).toBeLessThan(5)
  })

  it('心跳陈旧 4 分钟 → 大于 180s（规格 watchdog.heartbeat_stale_s 判定）', () => {
    const hb = join(dir, HEARTBEAT_FILENAME)
    writeFileSync(hb, '')
    const stale = new Date(Date.now() - 240_000)
    utimesSync(hb, stale, stale)
    expect(heartbeatAgeSeconds(dir)).toBeGreaterThan(180)
  })
})
