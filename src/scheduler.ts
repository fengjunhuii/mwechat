import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * M3 定时结构化调度器（规格 P1-2/E10）：
 * 每天定时 + 手动 `同步` 指令触发 mobsidian 的 /wiki-ingest 管线（claude headless）。
 * 单飞（running 时不重复触发）；E10：失败微信通知；超时强杀。
 */

export interface SchedulerState {
  running: boolean
  startedAt?: string
  lastRunAt?: string
  lastReason?: string
  lastResult?: 'success' | 'failed' | 'timeout'
}

export interface DailyTime {
  hour: number
  minute: number
}

/** 解析每日 cron（仅支持「分 时 * * *」形态，如 "0 22 * * *"）；不合法回退 22:00。 */
export function parseDailyCron(cron: string): DailyTime {
  const fields = cron.trim().split(/\s+/u)
  if (fields.length === 5 && fields[2] === '*' && fields[3] === '*' && fields[4] === '*') {
    const minute = Number(fields[0])
    const hour = Number(fields[1])
    if (Number.isInteger(hour) && hour >= 0 && hour <= 23 && Number.isInteger(minute) && minute >= 0 && minute <= 59) {
      return { hour, minute }
    }
  }
  return { hour: 22, minute: 0 }
}

export class IngestScheduler {
  private running = false
  private startedAt = ''
  private lastRunAt = ''
  private lastReason = ''
  private lastResult?: 'success' | 'failed' | 'timeout'
  private lastScheduledDate = ''
  private child: ReturnType<typeof spawn> | null = null
  private timer: ReturnType<typeof setInterval>

  constructor(
    private readonly mobsidianRoot: string,
    private readonly claudeBin: string,
    private cron: string,
    private scope: string,
    private readonly logDir: string,
    private readonly notify: (text: string) => Promise<void>,
    private readonly wlog: (line: string) => void,
    private readonly timeoutMs = 45 * 60_000,
  ) {
    // 管线状态持久化：重启后状态行仍可见（修复「跑过却显示从未运行」）
    try {
      const stateFile = join(logDir, '..', 'data', 'ingest-state.json')
      if (existsSync(stateFile)) {
        const s = JSON.parse(readFileSync(stateFile, 'utf8')) as { lastRunAt?: string; lastReason?: string; lastResult?: 'success' | 'failed' | 'timeout' }
        this.lastRunAt = s.lastRunAt ?? ''
        this.lastReason = s.lastReason ?? ''
        this.lastResult = s.lastResult
      }
    } catch {
      // 状态文件坏 → 视为无历史
    }
    this.timer = setInterval(() => this.checkSchedule(), 60_000)
    this.timer.unref()
  }

  /** 控制台热生效（规格 C-6：schedule.ingest_cron/scope 热加载）。 */
  updateSchedule(cron: string, scope: string): void {
    this.cron = cron
    this.scope = scope
  }

  /** 控制台 /api/ingest/now 的 409 判定依据。 */
  isRunning(): boolean {
    return this.running
  }

  stop(): void {
    clearInterval(this.timer)
    if (this.child) this.child.kill()
  }

  private checkSchedule(): void {
    const { hour, minute } = parseDailyCron(this.cron)
    const now = new Date()
    const today = now.toLocaleDateString('sv')
    if (now.getHours() === hour && now.getMinutes() >= minute && now.getMinutes() < minute + 2 && this.lastScheduledDate !== today) {
      this.lastScheduledDate = today
      void this.ingestNow('定时').catch((err: unknown) => {
        this.wlog(`定时触发异常：${err instanceof Error ? err.message : String(err)}`)
      })
    }
  }

  /** 手动/定时触发一次管线；running 时拒绝并返回原因。 */
  async ingestNow(reason: string): Promise<{ ok: boolean; summary: string }> {
    if (this.running) return { ok: false, summary: '管线正在运行中，请稍后再试' }
    this.running = true
    this.startedAt = new Date().toISOString()
    this.lastReason = reason
    this.wlog(`触发 /wiki-ingest（${reason}）`)
    void this.notify(`🔁 结构化管线已触发（${reason}）· 预计数分钟，完成后通知`)

    const result = await new Promise<{ code: number | null; timedOut: boolean }>((resolve) => {
      const logPath = join(this.logDir, 'ingest-last.log')
      let child: ReturnType<typeof spawn>
      // 范围指令内置于 prompt（headless 无人值守，管线不得停下来询问处理范围）
      const prompt = `/wiki-ingest ${this.scope}`
      try {
        child = spawn(this.claudeBin, ['-p', prompt, '--dangerously-skip-permissions'], {
          cwd: this.mobsidianRoot,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err) {
        this.wlog(`claude 启动失败：${err instanceof Error ? err.message : String(err)}`)
        resolve({ code: -1, timedOut: false })
        return
      }
      this.child = child
      let out = ''
      child.stdout?.on('data', (d: Buffer) => (out += d.toString()))
      child.stderr?.on('data', (d: Buffer) => (out += d.toString()))
      let timedOut = false
      const killer = setTimeout(() => {
        timedOut = true
        child.kill('SIGKILL')
      }, this.timeoutMs)
      killer.unref()
      child.on('exit', (code) => {
        clearTimeout(killer)
        try {
          mkdirSync(dirname(logPath), { recursive: true })
          writeFileSync(logPath, out.slice(-100_000), 'utf8')
        } catch {
          // 日志写失败不影响主流程
        }
        resolve({ code: timedOut ? -2 : (code ?? -1), timedOut })
      })
    })

    this.running = false
    this.child = null
    this.lastRunAt = new Date().toISOString()
    if (result.timedOut) {
      this.lastResult = 'timeout'
      this.persistState()
      await this.notify(`⚠️ 定时结构化超时被终止（>${Math.round(this.timeoutMs / 60000)} 分钟），素材仍在 _raw/，稍后重试`)
      return { ok: false, summary: 'timeout' }
    }
    if (result.code === 0) {
      this.lastResult = 'success'
      this.persistState()
      await this.notify('✅ 结构化完成 · 素材已长成 wiki/ 页面（见 log.md 与本轮更新）')
      return { ok: true, summary: 'success' }
    }
    this.lastResult = 'failed'
    this.persistState()
    await this.notify(`⚠️ 结构化管线失败（exit ${result.code}），素材保留在 _raw/，下个周期自动重试；详见 logs/ingest-last.log`)
    return { ok: false, summary: `exit ${result.code}` }
  }

  private persistState(): void {
    try {
      const stateFile = join(this.logDir, '..', 'data', 'ingest-state.json')
      mkdirSync(dirname(stateFile), { recursive: true })
      writeFileSync(stateFile, JSON.stringify({ lastRunAt: this.lastRunAt, lastReason: this.lastReason, lastResult: this.lastResult }), 'utf8')
    } catch {
      // 持久化失败不影响主流程
    }
  }

  /** `状态` 指令的管线行（替代 M1 的「本期未接」）。 */
  statusLine(): string {
    if (this.running) return `管线：运行中（自 ${this.startedAt.slice(11, 19)}，${this.lastReason}）`
    if (!this.lastRunAt) return '管线：从未运行'
    return `管线：上次${this.lastResult === 'success' ? '成功' : this.lastResult ?? '运行'}于 ${this.lastRunAt.slice(0, 16).replace('T', ' ')}（${this.lastReason}）`
  }
}
