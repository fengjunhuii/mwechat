#!/usr/bin/env node
/**
 * W1 验收脚本（规格 docs/specs/05-spec-console.md §7 自动化轨 A-1~A-16；大纲行 6 交付）。
 *
 * 形态：沙箱真服务全形态——
 *   · 隔离编译：tsc --outDir 沙箱/dist（不触碰真实 dist 部署路径，watchdog 不受影响）；
 *   · 真实子进程绑定 127.0.0.1:6178（A-16 全形态：netstat 判 127.0.0.1 LISTENING 非 0.0.0.0）；
 *   · 真实优雅停机链（gateway→scheduler→心跳→锁释放→exit 0）+ 真实 watchdog-check.mjs
 *     原样复制进沙箱执行拉起（A-13 全形态）；
 *   · 网关/调度器打桩：微信登录需扫码、管线触发会起真实 claude CLI——均不可无人值守，
 *     边界声明见 docs/phases/phase_06_acceptance.md §2；
 *   · LLM 上游=本地 mock（运行预算 0；A-7 真实上游从未实测——行 4/行 6 均 mock 形态，留人首验）。
 *
 * 运行：node scripts/accept-w1.mjs
 * 退出码：0=全过；1=有 FAIL；2=前置条件不满足（6178 被占/构建失败），未进入断言。
 * 环境要求：端口 6178 空闲；node_modules 已安装。
 */
import { createServer } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, utimesSync, openSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CONSOLE_PORT = 6178
const BASE = `http://127.0.0.1:${CONSOLE_PORT}`
const TEST_KEY = 'ACCEPT-KEY-9f8e7d6c5b'
const TEXT_MODEL = 'Accept-Model-9G'
const MATERIAL_NAME = '2026-12-08-Building effective agents.md'

let passCount = 0
let failCount = 0
function check(label, ok, detail = '') {
  if (ok) {
    passCount++
    console.log(`PASS  ${label}`)
  } else {
    failCount++
    console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function pollUntil(fn, timeoutMs, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs
  let lastErr = ''
  while (Date.now() < deadline) {
    try {
      const v = await fn()
      if (v) return { ok: true, elapsed: timeoutMs - (deadline - Date.now()) }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err)
    }
    await sleep(intervalMs)
  }
  return { ok: false, elapsed: timeoutMs, lastErr }
}

function netstatLines(port) {
  const r = spawnSync('netstat', ['-ano'], { encoding: 'utf8', timeout: 15_000 })
  return (r.stdout ?? '').split('\n').filter((l) => l.includes(`:${port} `))
}

async function fetchRes(path, init) {
  return fetch(`${BASE}${path}`, init)
}

// ---------- 沙箱服务入口（写入沙箱 dist/main.js；watchdog 拉起的就是它） ----------
// 复刻 src/main.ts 装配顺序与停机链：真锁/心跳/队列/配置/控制台/消费循环；网关与调度器打桩。
const HARNESS_MAIN = [
  "// W1 验收沙箱服务入口（由 scripts/accept-w1.mjs 生成，勿手改）。",
  "// 复刻 src/main.ts 控制台装配与优雅停机链；网关/调度器打桩（扫码与 claude CLI 不可无人值守，",
  "// 边界见 docs/phases/phase_06_acceptance.md §2）。watchdog-check.mjs 以 node dist/main.js 拉起本入口。",
  "import { mkdirSync } from 'node:fs'",
  "import { join, dirname } from 'node:path'",
  "import { fileURLToPath } from 'node:url'",
  "import { loadConfig } from './config.js'",
  "import { acquireServiceLock, LockHeldError } from './lock.js'",
  "import { initLogger, log } from './logger.js'",
  "import { MessageQueue } from './queue.js'",
  "import { startHeartbeat } from './heartbeat.js'",
  "import { makeLlmConfig } from './llm.js'",
  "import { SeenUrls } from './dedup.js'",
  "import { startConsumer } from './consumer.js'",
  "import { loadDotEnv } from './env.js'",
  "import { createConsoleServer } from './console.js'",
  "",
  "const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')",
  "const dataDir = join(repoRoot, 'data')",
  "",
  "async function main() {",
  "  mkdirSync(dataDir, { recursive: true })",
  "  loadDotEnv(repoRoot)",
  "  initLogger(repoRoot)",
  "  log('鲸吞启动 · 验收沙箱 · 仓库根 ' + repoRoot)",
  "",
  "  let config",
  "  try {",
  "    config = loadConfig(repoRoot)",
  "  } catch (err) {",
  "    log('配置错误：' + (err instanceof Error ? err.message : String(err)))",
  "    process.exit(1)",
  "  }",
  "",
  "  let lock",
  "  try {",
  "    lock = acquireServiceLock(dataDir)",
  "  } catch (err) {",
  "    if (err instanceof LockHeldError) {",
  "      console.error('[鲸吞] ' + err.message + '。同一时间只允许一个实例（防双开）。')",
  "      process.exit(2)",
  "    }",
  "    throw err",
  "  }",
  "  log('服务锁已获取（PID ' + process.pid + '）')",
  "",
  "  const queue = new MessageQueue(dataDir)",
  "  const stopHeartbeat = startHeartbeat(dataDir)",
  "",
  "  let llm",
  "  try {",
  "    llm = makeLlmConfig(config)",
  "  } catch (err) {",
  "    log('⚠️ ' + (err instanceof Error ? err.message : String(err)) + '——验收沙箱降级')",
  "    llm = { baseUrl: '', apiKey: '', textModel: '', visionModel: '' }",
  "  }",
  "",
  "  const gateway = { isOnline: () => true, stop: () => {} }",
  "  const scheduler = {",
  "    statusLine: () => '管线：验收沙箱（未运行）',",
  "    isRunning: () => false,",
  "    ingestNow: async () => ({ ok: true, summary: '验收沙箱：未执行真实管线' }),",
  "    updateSchedule: () => {},",
  "    stop: () => {},",
  "  }",
  "",
  "  const configHolder = { current: config }",
  "  const shutdown = (reason) => {",
  "    log('收到 ' + reason + '，开始收尾')",
  "    void (async () => {",
  "      gateway.stop()",
  "      scheduler.stop()",
  "      stopHeartbeat()",
  "      lock.release()",
  "      log('收尾完成，退出')",
  "      process.exit(0)",
  "    })()",
  "  }",
  "  const consoleServer = createConsoleServer({",
  "    repoRoot, dataDir, port: 6178, configHolder, queue,",
  "    scheduler, gateway,",
  "    shutdown: () => shutdown('控制台重启请求'),",
  "  })",
  "  try {",
  "    await consoleServer.start()",
  "  } catch (err) {",
  "    log('控制台启动失败：' + (err instanceof Error ? err.message : String(err)))",
  "    if (err && err.code === 'EADDRINUSE') log('端口 6178 被占用（EADDRINUSE）——不自动换端口，退出')",
  "    gateway.stop()",
  "    scheduler.stop()",
  "    stopHeartbeat()",
  "    lock.release()",
  "    process.exit(1)",
  "  }",
  "",
  "  const seen = new SeenUrls(dataDir)",
  "  const consumerDeps = {",
  "    queue, dataDir,",
  "    reply: async () => {},",
  "    llm, seen,",
  "    get config() { return configHolder.current },",
  "  }",
  "  startConsumer(consumerDeps)",
  "  log('消费循环已启动（验收沙箱）')",
  "",
  "  process.on('SIGINT', () => shutdown('SIGINT'))",
  "  process.on('SIGTERM', () => shutdown('SIGTERM'))",
  "}",
  "",
  "void main()",
  "",
].join('\n')

function sandboxConfigYaml(mockBaseUrl, mobsRoot) {
  return `# W1 验收沙箱夹具（scripts/accept-w1.mjs 生成）
mobsidian_root: "${mobsRoot}"

schedule:
  ingest_cron: "0 22 * * *"   # 每日 22:00
  heartbeat: "09:00"
  scope: "验收沙箱范围"

dedup:
  window_days: 30

translate:
  enabled: true               # 翻译开关

limits:
  image_max_mb: 20
  ocr_min_chars: 10
  body_min_chars: 200
  fetch_timeout_s: 20

retry:
  backoff_seconds: [10, 60, 300]

watchdog:
  check_interval_s: 300
  heartbeat_stale_s: 180

llm:
  base_url: "${mockBaseUrl}"   # 本地 mock 上游（运行预算 0）
  api_key_env: "WEKB_LLM_API_KEY"
  text_model: "${TEXT_MODEL}"
  vision_model: "${TEXT_MODEL}"
`
}

const MATERIAL_FIXTURE = `---
title: "Building effective agents"
created: "2026-12-08T22:00:00.000Z"
status: "pending"
content_type: "article"
---

正文内容（A-8 验收夹具）
`

// ---------- 沙箱组装 ----------

async function startMockLlm(mockSeen) {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c.toString()))
    req.on('end', () => {
      mockSeen.push({ auth: req.headers['authorization'] ?? '', body })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return { baseUrl: `http://127.0.0.1:${port}/v1`, close: () => server.close() }
}

function buildSandboxDist(sandbox) {
  console.log('STEP  沙箱隔离编译（tsc --outDir 沙箱，不触碰真实 dist）')
  const r = spawnSync(
    process.execPath,
    [join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(REPO_ROOT, 'tsconfig.json'), '--outDir', join(sandbox, 'dist')],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 },
  )
  return { ok: r.status === 0, output: `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim() }
}

function assembleSandbox(sandbox, mockBaseUrl) {
  const mobsRoot = join(sandbox, 'mobsidian').replace(/\\/gu, '/')
  mkdirSync(join(sandbox, 'data'), { recursive: true })
  mkdirSync(join(sandbox, 'logs'), { recursive: true })
  mkdirSync(join(sandbox, 'scripts'), { recursive: true })
  mkdirSync(join(mobsRoot, '_raw', 'wechat'), { recursive: true })
  writeFileSync(join(sandbox, 'mobsidian', '_raw', 'wechat', MATERIAL_NAME), MATERIAL_FIXTURE, 'utf8')
  writeFileSync(join(sandbox, 'config.yaml'), sandboxConfigYaml(mockBaseUrl, mobsRoot), 'utf8')
  writeFileSync(join(sandbox, '.env'), `WEKB_LLM_API_KEY=${TEST_KEY}\n`, 'utf8')
  // A-9「尾部」语义夹具：预写 205 行编号日志，切尾 200 后 line-001 必被截掉、line-205 必在
  const numbered = Array.from({ length: 205 }, (_, i) => `line-${String(i + 1).padStart(3, '0')} 预写夹具\n`).join('')
  writeFileSync(join(sandbox, 'logs', 'bot.log'), numbered, 'utf8')
  // 真 watchdog 原样复制：repoRoot 由脚本自身位置推导 → 指向沙箱
  writeFileSync(join(sandbox, 'scripts', 'watchdog-check.mjs'), readFileSync(join(REPO_ROOT, 'scripts', 'watchdog-check.mjs')))
  // 编译产物 main.js 替换为沙箱装配入口（同目录其余模块均为真编译产物）
  writeFileSync(join(sandbox, 'dist', 'main.js'), HARNESS_MAIN, 'utf8')
}

function spawnService(sandbox) {
  const outPath = join(sandbox, 'service-stdout.log')
  const errPath = join(sandbox, 'service-stderr.log')
  const outFd = openSync(outPath, 'w')
  const errFd = openSync(errPath, 'w')
  const child = spawn(process.execPath, [join(sandbox, 'dist', 'main.js')], {
    cwd: sandbox,
    stdio: ['ignore', outFd, errFd],
  })
  return { child, outPath, errPath }
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({ timedOut: true, code: null }), timeoutMs)
    child.once('exit', (code) => {
      clearTimeout(t)
      resolve({ timedOut: false, code })
    })
  })
}

function readPidFromLock(sandbox) {
  try {
    const raw = JSON.parse(readFileSync(join(sandbox, 'data', 'service.lock'), 'utf8'))
    return typeof raw.pid === 'number' ? raw.pid : null
  } catch {
    return null
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function runWatchdogTick(sandbox) {
  // MUTATION-TARGET-1：行6 变异检查点——真实 watchdog-check.mjs 单次检查（等价计划任务每 5 分钟的一次 tick）
  return spawnSync(process.execPath, [join(sandbox, 'scripts', 'watchdog-check.mjs')], {
    cwd: sandbox, encoding: 'utf8', timeout: 30_000,
  })
}

function printServiceTail(sandbox, note) {
  for (const f of ['service-stdout.log', 'service-stderr.log']) {
    const p = join(sandbox, f)
    if (existsSync(p)) console.log(`--- ${note} ${f} 尾部 ---\n${readFileSync(p, 'utf8').split('\n').slice(-15).join('\n')}`)
  }
  const bot = join(sandbox, 'logs', 'bot.log')
  if (existsSync(bot)) console.log(`--- ${note} logs/bot.log 尾部 ---\n${readFileSync(bot, 'utf8').split('\n').slice(-20).join('\n')}`)
}

// ---------- 主流程 ----------

// 前置：6178 必须空闲（被占即 ABORT，绝不碰既有监听进程）
const pre = netstatLines(CONSOLE_PORT).filter((l) => l.includes('LISTENING'))
if (pre.length > 0) {
  console.log(`ABORT  端口 ${CONSOLE_PORT} 已被占用，不进入验收（不杀既有进程）：\n${pre.join('\n')}`)
  process.exit(2)
}

const mockSeen = []
const mock = await startMockLlm(mockSeen)
const sandbox = mkdtempSync(join(REPO_ROOT, '.harness', 'accept-w1-'))
console.log(`STEP  沙箱：${sandbox}`)

const build = buildSandboxDist(sandbox)
check('BUILD 沙箱隔离编译成功（真实 dist 不受影响）', build.ok, build.output.slice(0, 400))
if (!build.ok) {
  mock.close()
  rmSync(sandbox, { recursive: true, force: true })
  process.exit(2)
}

// DRIFT 装配对齐：HARNESS_MAIN 复刻 src/main.ts 的停机链——源码链变更/换序时本验收必须红，防复刻静默漂移
const mainSrc = readFileSync(join(REPO_ROOT, 'src', 'main.ts'), 'utf8')
const CHAIN = ['gateway.stop()', 'scheduler.stop()', 'stopHeartbeat()', 'lock.release()', 'process.exit(0)']
function chainSeq(text) {
  let pos = -1
  return CHAIN.map((m) => {
    const at = text.indexOf(m, pos + 1)
    pos = at
    return at
  })
}
const srcSeq = chainSeq(mainSrc)
const harnessSeq = chainSeq(HARNESS_MAIN)
check(
  'DRIFT 沙箱装配入口停机链与 src/main.ts 对齐（gateway→scheduler→心跳→锁→exit0）',
  srcSeq.every((v) => v >= 0) && harnessSeq.every((v) => v >= 0),
  `srcSeq=${srcSeq.join(',')} harnessSeq=${harnessSeq.join(',')}`,
)

let svc = null
try {
  assembleSandbox(sandbox, mock.baseUrl)
  svc = spawnService(sandbox)
  // 服务就绪：GET / 公开探活
  const up = await pollUntil(async () => (await fetchRes('/')).status === 200, 30_000)
  if (!up.ok) {
    printServiceTail(sandbox, '启动失败')
    throw new Error(`沙箱服务 30s 未就绪：${up.lastErr}`)
  }
  const token = readFileSync(join(sandbox, 'data', 'console-token'), 'utf8').trim()
  const auth = { Authorization: `Bearer ${token}` }
  const jsonHeaders = { ...auth, 'Content-Type': 'application/json' }
  console.log(`STEP  服务就绪（127.0.0.1:${CONSOLE_PORT}），token 已从沙箱 data/console-token 读取`)

  // A-1 无 token → 401
  let res = await fetchRes('/api/status')
  check('A-1 无 token GET /api/status → 401', res.status === 401, `got ${res.status}`)

  // A-2 错 token → 401
  res = await fetchRes('/api/status', { headers: { Authorization: `Bearer ${'x'.repeat(64)}` } })
  check('A-2 错 token GET /api/status → 401', res.status === 401, `got ${res.status}`)

  // A-3 正确 Bearer → 200 含 §5.1 全部 10 字段
  res = await fetchRes('/api/status', { headers: auth })
  const statusBody = await res.json()
  const needKeys = ['online', 'uptime_s', 'heartbeat_age_s', 'backlog', 'today_done', 'materials_total', 'pipeline_line', 'bound_account_masked', 'llm_calls_today', 'watchdog']
  check('A-3 Bearer 200 且含规格全部状态字段', res.status === 200 && needKeys.every((k) => k in statusBody), JSON.stringify(statusBody).slice(0, 220))

  // A-4 config 脱敏：api_key={configured:true}，全文无 key 值/sk- 串
  res = await fetchRes('/api/config', { headers: auth })
  const configText = await res.text()
  const configBody = JSON.parse(configText)
  check(
    'A-4 GET /api/config 200 且 api_key={configured:true} 全文无密钥',
    res.status === 200 && configBody.config.llm.api_key.configured === true && !configText.includes(TEST_KEY) && !configText.includes('sk-'),
    configText.slice(0, 200),
  )

  // A-5 PUT dedup.window_days=45 → written+hot
  res = await fetchRes('/api/config', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ 'dedup.window_days': 45 }) })
  const putBody = await res.json()
  const r45 = putBody.results?.[0]
  check('A-5 PUT 45 → 200 results.written=true hot=true', res.status === 200 && r45?.written === true && r45?.hot === true, JSON.stringify(putBody).slice(0, 200))

  // A-15 PUT 后立即 GET → 回读=写入值（原子写无半截态）
  res = await fetchRes('/api/config', { headers: auth })
  const readback = (await res.json()).config.dedup.window_days
  check('A-15 PUT 后立即 GET 回读=45', readback === 45, `got ${readback}`)

  // A-6 越界 999 → 400 含范围说明
  res = await fetchRes('/api/config', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ 'dedup.window_days': 999 }) })
  const badBody = await res.json()
  check('A-6 PUT 999 → 400 且 error 含范围说明', res.status === 400 && /365|范围/u.test(badBody.error + JSON.stringify(badBody.results ?? '')), JSON.stringify(badBody).slice(0, 200))

  // A-7 LLM test（本地 mock 上游，真实 HTTP 链路：子进程按盘上 config + .env key 发起；C-7 细节一并断言）
  res = await fetchRes('/api/llm/test', { method: 'POST', headers: auth })
  const llmBody = await res.json()
  const reqBody = mockSeen[0]?.body ?? ''
  const mockHit =
    mockSeen.length === 1 &&
    mockSeen[0].auth === `Bearer ${TEST_KEY}` &&
    reqBody.includes(TEXT_MODEL) &&
    reqBody.includes('"max_tokens":8') &&
    reqBody.includes('回复 OK')
  check(
    'A-7 POST /api/llm/test → 200 ok=true 含 latency_ms（mock 上游真实往返，max_tokens=8+提示词符合 C-7）',
    res.status === 200 && llmBody.ok === true && typeof llmBody.latency_ms === 'number' && llmBody.model === TEXT_MODEL && mockHit,
    `${JSON.stringify(llmBody).slice(0, 160)} mockHits=${mockSeen.length}`,
  )

  // A-8 素材列表含规格点名素材
  res = await fetchRes('/api/materials', { headers: auth })
  const matsBody = await res.json()
  check(
    'A-8 GET /api/materials 200 含 2026-12-08-Building effective agents.md',
    res.status === 200 && Array.isArray(matsBody.materials) && matsBody.materials.some((m) => m.name === MATERIAL_NAME),
    JSON.stringify(matsBody).slice(0, 200),
  )

  // A-9 日志尾部：bot.log 非空 ≤200 行，且为「尾部」切片（夹具 205 行编号：line-205 在、line-001 必被截掉）
  res = await fetchRes('/api/logs/bot', { headers: auth })
  const logBody = await res.json()
  const joined = Array.isArray(logBody.lines) ? logBody.lines.join('\n') : ''
  check(
    'A-9 GET /api/logs/bot 200 lines 非空 ≤200 且为尾部（含 line-205、不含 line-001）',
    res.status === 200 && Array.isArray(logBody.lines) && logBody.lines.length > 0 && logBody.lines.length <= 200 && joined.includes('line-205') && !joined.includes('line-001'),
    `len=${logBody.lines?.length} head=${joined.slice(0, 60)}`,
  )

  // A-10 非白名单 → 404
  res = await fetchRes('/api/logs/evil', { headers: auth })
  check('A-10 GET /api/logs/evil → 404', res.status === 404, `got ${res.status}`)

  // A-11 路径穿越 → 404
  res = await fetchRes('/api/logs/..%2F..%2Fconfig.yaml', { headers: auth })
  check('A-11 GET /api/logs/..%2F..%2Fconfig.yaml → 404', res.status === 404, `got ${res.status}`)

  // A-12 无 X-Confirm → 403（且服务不受影响）
  res = await fetchRes('/api/service/restart', { method: 'POST', headers: auth })
  const stillUp = (await fetchRes('/')).status === 200
  check('A-12 POST restart 无 X-Confirm → 403 且服务不受影响', res.status === 403 && stillUp, `403=${res.status} up=${stillUp}`)

  // A-14 GET / 无 token → 200 text/html 且不含 token 内容
  res = await fetchRes('/')
  const html = await res.text()
  check(
    'A-14 GET / 200 text/html 且响应体不含 token',
    res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/html') && !html.includes(token),
    `ct=${res.headers.get('content-type')} len=${html.length}`,
  )
  // A-14b（行 5 先例延续）：GET / 下发的就是正式控制台页字节
  check(
    'A-14b 正式页 served（四页签/深色锚/token 视图/零 innerHTML）',
    ['data-tab="overview"', 'data-tab="settings"', 'data-tab="materials"', 'data-tab="logs"', '--bg:#111418', '访问令牌', '保存并进入'].every((s) => html.includes(s)) && !/\.innerHTML\b/u.test(html),
    `len=${html.length}`,
  )

  // ===== A-13 全形态：带 X-Confirm → 202 → 优雅停机 → watchdog 拉起 → 恢复 200 =====
  const tRestart = Date.now()
  res = await fetchRes('/api/service/restart', { method: 'POST', headers: { ...auth, 'X-Confirm': 'restart' } })
  const restartBody = await res.json()
  check('A-13·1 带 X-Confirm → 202 含 watchdog 文案', res.status === 202 && /watchdog/.test(restartBody.message ?? ''), `got ${res.status} ${JSON.stringify(restartBody).slice(0, 120)}`)

  const exit = await waitForExit(svc.child, 10_000)
  const lockGone = !existsSync(join(sandbox, 'data', 'service.lock'))
  check('A-13·2 优雅停机：进程 exit 0 且锁已释放', !exit.timedOut && exit.code === 0 && lockGone, `code=${exit.code} timedOut=${exit.timedOut} lockGone=${lockGone}`)

  const botLog1 = existsSync(join(sandbox, 'logs', 'bot.log')) ? readFileSync(join(sandbox, 'logs', 'bot.log'), 'utf8') : ''
  check(
    'A-13·3 停机链日志（收到重启请求→收尾完成，退出）',
    botLog1.includes('收到 控制台重启请求，开始收尾') && botLog1.includes('收尾完成，退出'),
    botLog1.split('\n').slice(-6).join(' | ').slice(0, 220),
  )

  // 模拟心跳陈旧（≥180s）：把心跳文件 mtime 回拨 10 分钟，触发 watchdog 的陈旧判定
  const hbPath = join(sandbox, 'data', 'heartbeat')
  const stale = new Date(Date.now() - 600_000)
  utimesSync(hbPath, stale, stale)
  const wd = runWatchdogTick(sandbox)
  check('A-13·4 watchdog 单次检查执行（exit 0）', wd.status === 0, `status=${wd.status} ${(wd.stderr ?? '').slice(0, 120)}`)

  const recovery = await pollUntil(async () => {
    const r = await fetchRes('/api/status', { headers: auth })
    return r.status === 200
  }, 60_000)
  const recoverMs = Date.now() - tRestart
  const wdLog = existsSync(join(sandbox, 'logs', 'watchdog.log')) ? readFileSync(join(sandbox, 'logs', 'watchdog.log'), 'utf8') : ''
  const recovered =
    recovery.ok && recoverMs < 300_000 && wdLog.includes('已重启服务（PID') && /心跳陈旧|心跳文件不存在/u.test(wdLog)
  check(
    'A-13·5 watchdog 拉起后 /api/status 恢复 200（≤5 分钟窗口）',
    recovered,
    `recoverMs=${recoverMs} pollErr=${recovery.lastErr ?? ''} wdLog=${wdLog.split('\n').slice(-3).join(' | ').slice(0, 160)}`,
  )
  if (recovered) {
    // 恢复后原 token 直接可用（console-token 持久复用，B6 语义）；uptime 小 = 新进程
    const status2 = await (await fetchRes('/api/status', { headers: auth })).json()
    check('A-13·6 恢复后原 Bearer 可用且状态字段在（uptime 为新进程）', typeof status2.uptime_s === 'number' && status2.uptime_s < 120, JSON.stringify(status2).slice(0, 160))

    // ===== A-16 全形态：netstat 判仅 127.0.0.1:6178 LISTENING，无 0.0.0.0（规格指定验证方式） =====
    const lines = netstatLines(CONSOLE_PORT)
    const loopback = lines.some((l) => l.includes(`127.0.0.1:${CONSOLE_PORT}`) && l.includes('LISTENING'))
    const wildcard = lines.some((l) => l.includes(`0.0.0.0:${CONSOLE_PORT}`) || l.includes(`[::]:${CONSOLE_PORT}`))
    check('A-16 netstat 仅 127.0.0.1:6178 LISTENING，无通配绑定', loopback && !wildcard, lines.join(' | ').slice(0, 240))
  } else {
    check('A-13·6 恢复后原 Bearer 可用且状态字段在（uptime 为新进程）', false, '前置 A-13·5 未恢复，跳过')
    check('A-16 netstat 仅 127.0.0.1:6178 LISTENING，无通配绑定', false, '前置 A-13·5 未恢复，跳过')
  }
} catch (err) {
  failCount++
  console.log(`FAIL  运行中断 — ${err instanceof Error ? err.message : String(err)}`)
  printServiceTail(sandbox, '异常现场')
} finally {
  // 清理：优雅停掉 watchdog 拉起的新实例；兜底按沙箱锁 PID 强杀（仅限本沙箱进程）
  try {
    const newPid = readPidFromLock(sandbox)
    if (newPid && pidAlive(newPid)) {
      try {
        await fetchRes('/api/service/restart', { method: 'POST', headers: { Authorization: `Bearer ${readFileSync(join(sandbox, 'data', 'console-token'), 'utf8').trim()}`, 'X-Confirm': 'restart' } })
      } catch { /* 服务可能已死 */ }
      const gone = await pollUntil(async () => !pidAlive(newPid), 10_000, 300)
      if (!gone.ok) {
        spawnSync('taskkill', ['/PID', String(newPid), '/F', '/T'], { stdio: 'ignore', timeout: 10_000 })
        console.log(`STEP  兜底强杀沙箱实例 PID ${newPid}（仅限沙箱锁登记进程）`)
      }
    }
  } catch (e) {
    console.log(`STEP  清理异常：${e instanceof Error ? e.message : String(e)}`)
  }
  await sleep(400)
  const still = netstatLines(CONSOLE_PORT).filter((l) => l.includes('LISTENING'))
  check('清理 验证服已关、6178 端口已释放', still.length === 0, still.join(' | ').slice(0, 160))
  if (failCount > 0) {
    console.log(`STEP  有 FAIL：沙箱保留供排查 → ${sandbox}`)
  } else {
    rmSync(sandbox, { recursive: true, force: true })
  }
  mock.close()
}

console.log(`\nW1 验收结果：${passCount} PASS / ${failCount} FAIL`)
process.exit(failCount > 0 ? 1 : 0)
