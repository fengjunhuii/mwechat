import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { execFile } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { parse } from 'yaml'
import { loadConfig, type AppConfig } from './config.js'
import { applyConfigUpdate, HOT_KEYS, type ConfigHolder, type ScheduleTarget } from './config-write.js'
import { getLlmCallsToday } from './llm.js'
import { heartbeatAgeSeconds } from './lock.js'
import type { MessageQueue } from './queue.js'
import { CONSOLE_PAGE_HTML } from './console-page.js'
import type { PathsPayload } from './paths.js'
import { log } from './logger.js'

/**
 * W1 控制台后端（规格 05-spec-console §3.1 C-1~C-11 / §5 / §6）：
 * node:http 内嵌主进程，仅绑定 127.0.0.1:<port>（main 传 6178）；/api/* 全部 Bearer 鉴权，GET / 公开。
 * 端口占用 → start() reject（main 报 EADDRINUSE 并 exit 1，不自动换端口）。
 */

const execFileAsync = promisify(execFile)

export interface ConsoleScheduler {
  statusLine(): string
  isRunning(): boolean
  ingestNow(reason: string): Promise<{ ok: boolean; summary: string }>
  updateSchedule(cron: string, scope: string): void
}

export interface ConsoleGateway {
  isOnline(): boolean
}

export interface ConsoleDeps {
  repoRoot: string
  dataDir: string
  port: number
  configHolder: ConfigHolder
  queue: MessageQueue
  scheduler: ConsoleScheduler
  gateway: ConsoleGateway
  /** 危险操作回调：重启服务 1 秒后调用（主进程优雅停机，watchdog 拉起）。 */
  shutdown: (reason: string) => void
  /** 默认 repoRoot/logs；测试可隔离。 */
  logDir?: string
  /** watchdog 注册探测（默认查计划任务 WeKB-Watchdog；测试注入假探针）。 */
  watchdogProbe?: () => Promise<boolean>
  /** /api/status 附带路径清单（行 11；main 用 buildPathsPayload 生成；沙箱可不传）。 */
  pathsPayload?: PathsPayload
}

export interface ConsoleHandle {
  start: () => Promise<void>
  stop: () => void
  /** listen 后的真实端口（port=0 时为系统分配；start 前返回传入值）。 */
  port: () => number
}

const LOG_WHITELIST = ['bot', 'watchdog', 'ingest-last'] as const
const LOG_TAIL_LINES = 200
const BODY_LIMIT_BYTES = 1024 * 1024

class BodyTooLargeError extends Error {}
class BadRequestError extends Error {}

// ---------- token（规格 C-2 / B6） ----------

function ensureToken(dataDir: string): string {
  const path = join(dataDir, 'console-token')
  if (existsSync(path)) {
    const raw = readFileSync(path, 'utf8').trim()
    if (raw.length > 0) return raw
  }
  const token = randomBytes(32).toString('hex')
  const tmp = path + '.tmp'
  writeFileSync(tmp, token, 'utf8')
  renameSync(tmp, path)
  try {
    chmodSync(path, 0o600)
  } catch {
    // Windows 无 POSIX 权限位，尽力而为
  }
  return token
}

function tokenMatches(given: string, token: string): boolean {
  // 双侧 sha256 后比较：定长摘要 + timingSafeEqual，不泄漏长度/时序
  const a = createHash('sha256').update(given, 'utf8').digest()
  const b = createHash('sha256').update(token, 'utf8').digest()
  return timingSafeEqual(a, b)
}

function hasValidAuth(req: IncomingMessage, token: string): boolean {
  const header = req.headers['authorization']
  if (typeof header !== 'string') return false
  const match = /^Bearer\s+(.+)$/u.exec(header.trim())
  if (!match || !match[1]) return false
  return tokenMatches(match[1], token)
}

// ---------- 响应助手 ----------

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message })
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > BODY_LIMIT_BYTES) {
        // 不 destroy：先让 handler 把 413 送出去（destroy 会把响应一起掐死，客户端只见 ECONNRESET）
        reject(new BodyTooLargeError())
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

// ---------- 密钥过滤（规格 C-7/§5.3） ----------

export function filterSecrets(text: string, apiKey: string): string {
  let out = text
  if (apiKey.length >= 4) out = out.split(apiKey).join('[已过滤]')
  out = out.replace(/sk-[A-Za-z0-9_-]+/gu, '[已过滤]')
  out = out.replace(/Bearer\s+[A-Za-z0-9._-]+/gu, 'Bearer [已过滤]')
  return out
}

// ---------- status 组装（规格 §5.1 行 2） ----------

function readBoundAccountMasked(dataDir: string): string | null {
  try {
    const creds = JSON.parse(readFileSync(join(dataDir, 'credentials.json'), 'utf8')) as { user_id?: unknown }
    const uid = creds['user_id']
    if (typeof uid === 'string' && uid.length > 0) return uid.slice(0, 8) + '***'
  } catch {
    // 未绑定或文件损坏：视为未绑定
  }
  return null
}

function countMaterials(mobsidianRoot: string): number {
  const dir = join(mobsidianRoot, '_raw', 'wechat')
  if (!existsSync(dir)) return 0
  let count = 0
  for (const entry of readdirSync(dir)) {
    if (entry.endsWith('.md') && statSync(join(dir, entry)).isFile()) count += 1
  }
  return count
}

function defaultWatchdogProbe(): Promise<boolean> {
  return execFileAsync('schtasks', ['/query', '/tn', 'WeKB-Watchdog'], { timeout: 3000 })
    .then(() => true)
    .catch(() => false)
}

// ---------- config GET（规格 §5.1 行 3 / §5.3 脱敏） ----------

function readSanitizeExtra(repoRoot: string): unknown[] {
  try {
    const parsed = parse(readFileSync(join(repoRoot, 'config.yaml'), 'utf8')) as Record<string, unknown> | null
    const sanitize = parsed?.['sanitize']
    const extra = typeof sanitize === 'object' && sanitize !== null ? (sanitize as Record<string, unknown>)['extra'] : undefined
    return Array.isArray(extra) ? extra : []
  } catch {
    return []
  }
}

function toSnakeConfig(cfg: AppConfig, apiKeyConfigured: boolean, sanitizeExtra: unknown[]): Record<string, unknown> {
  return {
    mobsidian_root: cfg.mobsidianRoot,
    schedule: { ingest_cron: cfg.schedule.ingestCron, heartbeat: cfg.schedule.heartbeat, scope: cfg.schedule.scope },
    dedup: { window_days: cfg.dedup.windowDays },
    translate: { enabled: cfg.translate.enabled },
    limits: {
      image_max_mb: cfg.limits.imageMaxMb,
      ocr_min_chars: cfg.limits.ocrMinChars,
      body_min_chars: cfg.limits.bodyMinChars,
      fetch_timeout_s: cfg.limits.fetchTimeoutS,
    },
    retry: { backoff_seconds: [...cfg.retry.backoffSeconds] },
    watchdog: { check_interval_s: cfg.watchdog.checkIntervalS, heartbeat_stale_s: cfg.watchdog.heartbeatStaleS },
    llm: {
      base_url: cfg.llm.baseUrl,
      api_key_env: cfg.llm.apiKeyEnv,
      api_key: { configured: apiKeyConfigured },
      text_model: cfg.llm.textModel,
      vision_model: cfg.llm.visionModel,
    },
    sanitize: { extra: sanitizeExtra },
  }
}

// ---------- materials（规格 C-8 / B3 / B8） ----------

interface MaterialInfo {
  name: string
  status: string | null
  content_type: string | null
  created: string | null
  bytes: number
}

function splitFrontmatter(raw: string): { fmText: string; body: string } {
  if (!raw.startsWith('---')) return { fmText: '', body: raw }
  const closing = raw.indexOf('\n---', 3)
  if (closing === -1) return { fmText: '', body: raw }
  const fmText = raw.slice(4, closing).replace(/^\r?\n/u, '')
  const body = raw.slice(closing + 4).replace(/^\r?\n\r?\n?/u, '')
  return { fmText, body }
}

function frontmatterFields(raw: string): Record<string, unknown> | null {
  try {
    const { fmText } = splitFrontmatter(raw)
    if (!fmText) return null
    return parse(fmText) as Record<string, unknown>
  } catch {
    return null
  }
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function listMaterials(cfg: AppConfig): MaterialInfo[] | null {
  const dir = join(cfg.mobsidianRoot, '_raw', 'wechat')
  if (!existsSync(dir)) return null
  const out: MaterialInfo[] = []
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith('.md')) continue
    const full = join(dir, entry)
    let size = 0
    try {
      const st = statSync(full)
      if (!st.isFile()) continue
      size = st.size
    } catch {
      continue
    }
    let fm: Record<string, unknown> | null = null
    try {
      fm = frontmatterFields(readFileSync(full, 'utf8'))
    } catch {
      fm = null
    }
    out.push({
      name: entry,
      status: strOrNull(fm?.['status']),
      content_type: strOrNull(fm?.['content_type']),
      created: strOrNull(fm?.['created']),
      bytes: size,
    })
  }
  // created 倒序（新在前），无 created 的排最后
  out.sort((a, b) => {
    if (a.created && b.created) return b.created.localeCompare(a.created)
    if (a.created) return -1
    if (b.created) return 1
    return a.name.localeCompare(b.name)
  })
  return out
}

function isUnsafeMaterialName(name: string): boolean {
  return name.includes('/') || name.includes('\\') || name.includes('..')
}

// ---------- logs（规格 C-9 / B4） ----------

function readLogTail(logDir: string, name: string): string[] | null {
  if (!(LOG_WHITELIST as readonly string[]).includes(name)) return null
  const path = join(logDir, `${name}.log`)
  if (!existsSync(path)) return []
  const raw = readFileSync(path, 'utf8')
  const lines = raw.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.slice(-LOG_TAIL_LINES)
}

// ---------- llm/test（规格 C-7：当前已保存配置，max_tokens=8，60s，过滤密钥） ----------

interface LlmTestResult {
  ok: boolean
  model?: string
  latency_ms?: number
  error?: string
}

async function llmTest(repoRoot: string): Promise<LlmTestResult> {
  let cfg: AppConfig
  try {
    cfg = loadConfig(repoRoot)
  } catch (err) {
    return { ok: false, error: `配置读取失败：${err instanceof Error ? err.message : String(err)}` }
  }
  const apiKey = process.env[cfg.llm.apiKeyEnv] ?? ''
  if (!cfg.llm.baseUrl || !apiKey || !cfg.llm.textModel) {
    return { ok: false, error: 'LLM 配置不完整：需要 base_url、.env 的 key 与 text_model' }
  }
  const t0 = Date.now()
  try {
    const resp = await fetch(`${cfg.llm.baseUrl.replace(/\/+$/u, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: cfg.llm.textModel, messages: [{ role: 'user', content: '回复 OK' }], max_tokens: 8 }),
      signal: AbortSignal.timeout(60_000),
    })
    const latencyMs = Date.now() - t0
    if (!resp.ok) {
      const snippet = (await resp.text().catch(() => '')).slice(0, 200)
      return { ok: false, error: filterSecrets(`LLM HTTP ${resp.status}: ${snippet}`, apiKey) }
    }
    const json = (await resp.json()) as { choices?: Array<{ message?: { content?: unknown } }> }
    const content = json.choices?.[0]?.message?.content
    if (typeof content !== 'string') return { ok: false, error: filterSecrets('LLM 响应缺少 choices[0].message.content', apiKey) }
    return { ok: true, model: cfg.llm.textModel, latency_ms: latencyMs }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: filterSecrets(`连接失败：${message}`, apiKey) }
  }
}

// ---------- 主装配 ----------

export function createConsoleServer(deps: ConsoleDeps): ConsoleHandle {
  const logDir = deps.logDir ?? join(deps.repoRoot, 'logs')
  const watchdogProbe = deps.watchdogProbe ?? defaultWatchdogProbe
  let watchdogCache: { registered: boolean; at: number } | null = null
  let diskConfigHealthy = true
  let token = ''
  let actualPort = deps.port

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      // 兜底留痕：无日志的 500 无从定位（独立评审 F1）
      log(`控制台请求异常：${err instanceof Error ? err.message : String(err)}`)
      if (!res.headersSent) sendError(res, 500, '控制台内部错误')
      else res.end()
    })
  })

  async function checkWatchdog(): Promise<{ registered: boolean; check_interval_s: number; heartbeat_stale_s: number }> {
    const cfg = deps.configHolder.current
    if (watchdogCache && Date.now() - watchdogCache.at < 60_000) {
      return { registered: watchdogCache.registered, check_interval_s: cfg.watchdog.checkIntervalS, heartbeat_stale_s: cfg.watchdog.heartbeatStaleS }
    }
    const registered = await watchdogProbe()
    watchdogCache = { registered, at: Date.now() }
    return { registered, check_interval_s: cfg.watchdog.checkIntervalS, heartbeat_stale_s: cfg.watchdog.heartbeatStaleS }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname
    const method = (req.method ?? 'GET').toUpperCase()

    if (path === '/' && method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(CONSOLE_PAGE_HTML)
      return
    }

    if (!path.startsWith('/api/')) {
      sendError(res, 404, '资源不存在')
      return
    }

    // 鉴权先于路由：全部 /api/* 仅 Bearer（规格 C-2，禁 cookie/查询参数）
    if (!hasValidAuth(req, token)) {
      sendError(res, 401, '未授权：缺少或无效的 Bearer token')
      return
    }

    if (method === 'GET' && path === '/api/status') {
      const cfg = deps.configHolder.current
      const ageS = heartbeatAgeSeconds(deps.dataDir)
      const watchdog = await checkWatchdog()
      sendJson(res, 200, {
        online: deps.gateway.isOnline(),
        uptime_s: Math.floor(process.uptime()),
        heartbeat_age_s: Number.isFinite(ageS) ? Math.floor(ageS) : null,
        backlog: deps.queue.stats().backlog,
        today_done: deps.queue.stats().todayDone,
        materials_total: countMaterials(cfg.mobsidianRoot),
        pipeline_line: deps.scheduler.statusLine(),
        bound_account_masked: readBoundAccountMasked(deps.dataDir),
        llm_calls_today: getLlmCallsToday(),
        watchdog,
        ...(deps.pathsPayload ? { paths: deps.pathsPayload } : {}),
      })
      return
    }

    if (path === '/api/config' && method === 'GET') {
      // 返回盘上新值（A-15：PUT 后立即 GET 回读=写入值）；盘上解析失败 → 回退内存态（B1）
      let cfg: AppConfig
      let sanitizeExtra: unknown[]
      try {
        cfg = loadConfig(deps.repoRoot)
        sanitizeExtra = readSanitizeExtra(deps.repoRoot)
        if (!diskConfigHealthy) log('config.yaml 已恢复可解析')
        diskConfigHealthy = true
      } catch {
        cfg = deps.configHolder.current
        sanitizeExtra = []
        if (diskConfigHealthy) log('⚠️ config.yaml 无法解析（外部改坏？），/api/config 回退内存态')
        diskConfigHealthy = false
      }
      const configured = (process.env[cfg.llm.apiKeyEnv] ?? '').length > 0
      sendJson(res, 200, { config: toSnakeConfig(cfg, configured, sanitizeExtra), hot_keys: [...HOT_KEYS] })
      return
    }

    if (path === '/api/config' && method === 'PUT') {
      let bodyText: string
      try {
        bodyText = await readBody(req)
      } catch (err) {
        if (err instanceof BodyTooLargeError) sendError(res, 413, '请求体过大')
        else sendError(res, 400, '请求体读取失败')
        return
      }
      let updates: unknown
      try {
        updates = JSON.parse(bodyText || '{}')
      } catch {
        sendError(res, 400, '请求体不是合法 JSON')
        return
      }
      if (typeof updates !== 'object' || updates === null || Array.isArray(updates)) {
        sendError(res, 400, '请求体需为 JSON 对象')
        return
      }
      const outcome = applyConfigUpdate({
        repoRoot: deps.repoRoot,
        configHolder: deps.configHolder,
        scheduler: deps.scheduler,
        updates: updates as Record<string, unknown>,
      })
      if (outcome.ok) sendJson(res, 200, { results: outcome.results })
      else sendJson(res, 400, { error: '配置校验失败', results: outcome.results })
      return
    }

    if (path === '/api/llm/test' && method === 'POST') {
      const result = await llmTest(deps.repoRoot)
      if (result.ok) sendJson(res, 200, { ok: true, model: result.model, latency_ms: result.latency_ms })
      else sendError(res, 502, result.error ?? 'LLM 连接失败')
      return
    }

    if (path === '/api/materials' && method === 'GET') {
      const list = listMaterials(deps.configHolder.current)
      if (list === null) {
        sendError(res, 404, '素材目录不存在')
        return
      }
      sendJson(res, 200, { materials: list })
      return
    }

    if (path.startsWith('/api/materials/') && method === 'GET') {
      const rawName = path.slice('/api/materials/'.length)
      let name = ''
      try {
        name = decodeURIComponent(rawName)
      } catch {
        sendError(res, 404, '素材不存在')
        return
      }
      if (isUnsafeMaterialName(name)) {
        sendError(res, 404, '素材不存在')
        return
      }
      const list = listMaterials(deps.configHolder.current)
      if (list === null || !list.some((m) => m.name === name)) {
        sendError(res, 404, '素材不存在')
        return
      }
      const raw = readFileSync(join(deps.configHolder.current.mobsidianRoot, '_raw', 'wechat', name), 'utf8')
      const { fmText, body } = splitFrontmatter(raw)
      sendJson(res, 200, { name, frontmatter: fmText, body_preview: body.slice(0, 2000) })
      return
    }

    if (path.startsWith('/api/logs/') && method === 'GET') {
      // 白名单判定用原始路径段（不解码）——路径穿越形态直接 404（A-10/A-11）
      const name = path.slice('/api/logs/'.length)
      const lines = readLogTail(logDir, name)
      if (lines === null) {
        sendError(res, 404, '日志不存在')
        return
      }
      sendJson(res, 200, { name, lines })
      return
    }

    if (path === '/api/service/restart' && method === 'POST') {
      const confirm = req.headers['x-confirm']
      if (confirm !== 'restart') {
        sendError(res, 403, '缺少确认头 X-Confirm: restart')
        return
      }
      sendJson(res, 202, { message: '服务将在 1 秒后重启，watchdog ≤5 分钟拉起' })
      setTimeout(() => deps.shutdown('控制台重启请求'), 1000).unref()
      return
    }

    if (path === '/api/ingest/now' && method === 'POST') {
      if (deps.scheduler.isRunning()) {
        sendError(res, 409, '管线正在运行中，请稍后再试')
        return
      }
      void deps.scheduler
        .ingestNow('手动')
        .then((r) => log(`控制台触发管线完成：${r.summary}`))
        .catch((err: unknown) => log(`控制台触发管线异常：${err instanceof Error ? err.message : String(err)}`))
      sendJson(res, 202, { message: '已触发' })
      return
    }

    sendError(res, 404, '资源不存在')
  }

  return {
    port: () => actualPort,
    start: () => {
      return new Promise<void>((resolve, reject) => {
        try {
          token = ensureToken(deps.dataDir)
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)))
          return
        }
        const onListening = () => {
          const addr = server.address()
          if (addr && typeof addr === 'object') actualPort = addr.port
          log(`控制台已启动：http://127.0.0.1:${actualPort}`)
          resolve()
        }
        const onError = (err: Error) => {
          reject(err)
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(deps.port, '127.0.0.1')
      })
    },
    stop: () => {
      server.close()
    },
  }
}
