#!/usr/bin/env node
/**
 * watchdog 单次检查（Windows 计划任务每 5 分钟调用，规格 P1-6 / A-7）：
 * 1. 心跳文件新鲜（< stale 秒）→ 健康，直接退出
 * 2. 心跳陈旧/缺失 → 杀残留进程（lock PID）→ 分离重启 node dist/main.js
 * 3. 全程纯 node（statSync/spawnSync），无 shell 依赖
 */
import { existsSync, readFileSync, appendFileSync, mkdirSync, statSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = join(repoRoot, 'data')
const logPath = join(repoRoot, 'logs', 'watchdog.log')
const STALE_SECONDS = 180

mkdirSync(join(repoRoot, 'logs'), { recursive: true })
const wlog = (line) => appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`, 'utf8')

const heartbeatPath = join(dataDir, 'heartbeat')

function heartbeatAgeSeconds() {
  if (!existsSync(heartbeatPath)) return Number.POSITIVE_INFINITY
  return (Date.now() - statSync(heartbeatPath).mtimeMs) / 1000
}

function killByPid(pid) {
  // spawnSync 直调 taskkill（不走 shell，规避 MSYS 路径转换）
  const r = spawnSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true })
  return r.status === 0
}

const age = heartbeatAgeSeconds()
if (age < STALE_SECONDS) process.exit(0) // 健康
wlog(Number.isFinite(age) ? `心跳陈旧 ${Math.round(age)}s（阈值 ${STALE_SECONDS}s）` : '心跳文件不存在')

const lockPath = join(dataDir, 'service.lock')
if (existsSync(lockPath)) {
  try {
    const { pid } = JSON.parse(readFileSync(lockPath, 'utf8'))
    if (pid && killByPid(pid)) wlog(`已强杀残留进程 PID ${pid}`)
    else wlog(`lock PID ${pid} 不存活`)
    spawnSync('cmd.exe', ['/c', 'del', '/f', '/q', lockPath], { stdio: 'ignore', windowsHide: true })
  } catch (err) {
    wlog(`锁处理异常：${err.message}`)
  }
}

const entry = join(repoRoot, 'dist', 'main.js')
if (!existsSync(entry)) {
  wlog('dist/main.js 不存在：先执行 npm run build')
  process.exit(1)
}
const child = spawn(process.execPath, [entry], { cwd: repoRoot, detached: true, stdio: 'ignore', windowsHide: true })
child.unref()
wlog(`已重启服务（PID ${child.pid}）`)
