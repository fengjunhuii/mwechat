#!/usr/bin/env node
/**
 * W1 控制台后端冒烟（规格 §7 自动化轨，隔离环境执行——不碰 data/ logs/ mobsidian/ 真实数据，预算 0 只 mock LLM）。
 * 运行：npx tsx scripts/smoke-console.mjs   （退出码 0 = 全过）
 * 覆盖：A-1~A-15 的离线安全形态（A-7 用本地 mock 上游；A-13 的 watchdog 真实拉起、A-16 的真实 6178 绑定留待行 6 带真服务验收）。
 */
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.js'
import { createConsoleServer } from '../src/console.js'
import { MessageQueue } from '../src/queue.js'
import { buildPathsPayload } from '../src/paths.js'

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

const TEST_KEY = 'SMOKEKEY-1a2b3c4d5e'

const scheduler = {
  running: false,
  ingestCalls: [],
  statusLine: () => '管线：从未运行',
  isRunning: () => scheduler.running,
  ingestNow: async (reason) => {
    scheduler.ingestCalls.push(reason)
    return { ok: true, summary: 'success' }
  },
  updateSchedule: () => {},
}

async function startMockLlm() {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c.toString()))
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return { baseUrl: `http://127.0.0.1:${port}`, close: () => server.close() }
}

function netstatLines(port) {
  const r = spawnSync('netstat', ['-ano'], { encoding: 'utf8' })
  return (r.stdout ?? '').split('\n').filter((l) => l.includes(`:${port} `))
}

const mock = await startMockLlm()
const root = mkdtempSync(join(tmpdir(), 'wekb-smoke-'))
const dataDir = join(root, 'data')
const mobsRoot = join(root, 'mobsidian').replace(/\\/gu, '/')
const logDir = join(root, 'logs')
mkdirSync(dataDir, { recursive: true })
mkdirSync(logDir, { recursive: true })
mkdirSync(join(mobsRoot, '_raw', 'wechat'), { recursive: true })
writeFileSync(
  join(mobsRoot, '_raw', 'wechat', '2026-12-08-Building effective agents.md'),
  '---\ntitle: "Building effective agents"\ncreated: "2026-12-08T22:00:00.000Z"\nstatus: "pending"\ncontent_type: "article"\n---\n\n正文内容\n',
  'utf8',
)
writeFileSync(join(logDir, 'bot.log'), `${'l'.repeat(1)}\n`.repeat(5), 'utf8')
writeFileSync(
  join(root, 'config.yaml'),
  `# 冒烟夹具
mobsidian_root: "${mobsRoot}"

schedule:
  ingest_cron: "0 22 * * *"   # 每日 22:00
  heartbeat: "09:00"
  scope: "冒烟范围"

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
  base_url: "${mock.baseUrl}"   # mock 上游
  api_key_env: "WEKB_LLM_API_KEY"
  text_model: "Smoke-Model"
  vision_model: "Smoke-Model"
`,
  'utf8',
)
writeFileSync(join(root, '.env'), `${'WEKB_LLM_API_KEY'}=${TEST_KEY}\n`, 'utf8')
process.env['WEKB_LLM_API_KEY'] = TEST_KEY

const cfg = loadConfig(root)
const configHolder = { current: cfg }
let shutdownCalls = 0
const server = createConsoleServer({
  repoRoot: root,
  dataDir,
  port: 0,
  configHolder,
  queue: new MessageQueue(dataDir),
  scheduler,
  gateway: { isOnline: () => true },
  shutdown: () => {
    shutdownCalls++
  },
  logDir,
  watchdogProbe: async () => true,
  pathsPayload: buildPathsPayload({ mode: 'dev', execPath: '', root, mobsidianRoot: cfg.mobsidianRoot, port: 6178 }),
})
await server.start()
const port = server.port()
const base = `http://127.0.0.1:${port}`
const token = readFileSync(join(dataDir, 'console-token'), 'utf8').trim()
const auth = { Authorization: `Bearer ${token}` }
const jsonHeaders = { ...auth, 'Content-Type': 'application/json' }

try {
  // A-1 无 token → 401
  let res = await fetch(`${base}/api/status`)
  check('A-1 无 token → 401', res.status === 401, `got ${res.status}`)

  // A-2 错 token → 401
  res = await fetch(`${base}/api/status`, { headers: { Authorization: `Bearer ${'x'.repeat(64)}` } })
  check('A-2 错 token → 401', res.status === 401, `got ${res.status}`)

  // A-3 正确 Bearer → 200 含规格字段
  res = await fetch(`${base}/api/status`, { headers: auth })
  const statusBody = await res.json()
  check(
    'A-3 状态 200 且含规格字段',
    res.status === 200 && ['backlog', 'today_done', 'pipeline_line', 'llm_calls_today', 'watchdog', 'materials_total', 'bound_account_masked'].every((k) => k in statusBody),
    JSON.stringify(statusBody).slice(0, 200),
  )

  // A-3b 路径清单对象（行 11，规格 06 §4）
  const pv = statusBody.paths
  check(
    'A-3b paths 路径清单（mode/root/config/console_url，dev 无 exe_path）',
    !!pv && pv.mode === 'dev' && pv.root === root && pv.config === join(root, 'config.yaml') && !('exe_path' in pv) && pv.console_url === 'http://127.0.0.1:6178',
    JSON.stringify(pv)?.slice(0, 200) ?? 'paths 缺失',
  )

  // A-4 config 脱敏
  res = await fetch(`${base}/api/config`, { headers: auth })
  const configText = await res.text()
  const configBody = JSON.parse(configText)
  check(
    'A-4 api_key={configured:true} 且无 key 值',
    res.status === 200 && configBody.config.llm.api_key.configured === true && !configText.includes(TEST_KEY),
    configText.slice(0, 200),
  )

  // A-5 PUT window_days=45 → written+hot，回读 45
  res = await fetch(`${base}/api/config`, { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ 'dedup.window_days': 45 }) })
  const putBody = await res.json()
  const r45 = putBody.results?.[0]
  check('A-5 PUT 45 → written+hot', res.status === 200 && r45?.written === true && r45?.hot === true, JSON.stringify(putBody))

  // A-15 立即回读
  res = await fetch(`${base}/api/config`, { headers: auth })
  const readback = (await res.json()).config.dedup.window_days
  check('A-15 PUT 后立即 GET 回读=写入值', readback === 45, `got ${readback}`)

  // A-6 越界 → 400
  res = await fetch(`${base}/api/config`, { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ 'dedup.window_days': 999 }) })
  const badBody = await res.json()
  check('A-6 PUT 999 → 400 含范围说明', res.status === 400 && /365|范围/u.test(badBody.error + JSON.stringify(badBody.results ?? '')), JSON.stringify(badBody).slice(0, 200))

  // A-7 LLM test（mock 上游）
  res = await fetch(`${base}/api/llm/test`, { method: 'POST', headers: auth })
  const llmBody = await res.json()
  check('A-7 mock LLM → 200 ok+latency_ms', res.status === 200 && llmBody.ok === true && typeof llmBody.latency_ms === 'number' && llmBody.model === 'Smoke-Model', JSON.stringify(llmBody))

  // A-8 素材列表
  res = await fetch(`${base}/api/materials`, { headers: auth })
  const matsBody = await res.json()
  check(
    'A-8 列表含 2026-12-08-Building effective agents.md',
    res.status === 200 && Array.isArray(matsBody.materials) && matsBody.materials.some((m) => m.name === '2026-12-08-Building effective agents.md'),
    JSON.stringify(matsBody).slice(0, 200),
  )

  // 素材详情 + 穿越
  res = await fetch(`${base}/api/materials/${encodeURIComponent('2026-12-08-Building effective agents.md')}`, { headers: auth })
  const detailBody = await res.json()
  check('素材详情 → frontmatter+body_preview', res.status === 200 && detailBody.frontmatter.includes('status: "pending"') && detailBody.body_preview.includes('正文内容'), JSON.stringify(detailBody).slice(0, 200))
  res = await fetch(`${base}/api/materials/..%2F..%2Fconfig.yaml`, { headers: auth })
  check('素材路径穿越 → 404', res.status === 404, `got ${res.status}`)

  // A-9 日志尾部
  res = await fetch(`${base}/api/logs/bot`, { headers: auth })
  const logBody = await res.json()
  check('A-9 bot 日志 → 200 数组非空 ≤200', res.status === 200 && Array.isArray(logBody.lines) && logBody.lines.length > 0 && logBody.lines.length <= 200, JSON.stringify(logBody).slice(0, 120))

  // A-10/A-11 白名单
  res = await fetch(`${base}/api/logs/evil`, { headers: auth })
  check('A-10 非白名单 → 404', res.status === 404, `got ${res.status}`)
  res = await fetch(`${base}/api/logs/..%2F..%2Fconfig.yaml`, { headers: auth })
  check('A-11 日志路径穿越 → 404', res.status === 404, `got ${res.status}`)

  // A-12 restart 无确认 → 403
  res = await fetch(`${base}/api/service/restart`, { method: 'POST', headers: auth })
  check('A-12 无 X-Confirm → 403', res.status === 403 && shutdownCalls === 0, `got ${res.status}`)

  // A-13 restart 带确认 → 202（隔离环境：shutdown 回调记录；真实 watchdog 拉起=行 6）
  res = await fetch(`${base}/api/service/restart`, { method: 'POST', headers: { ...auth, 'X-Confirm': 'restart' } })
  const restartBody = await res.json()
  check('A-13 带 X-Confirm → 202', res.status === 202 && typeof restartBody.message === 'string', `got ${res.status}`)
  await new Promise((r) => setTimeout(r, 1300))
  check('A-13 后续 shutdown 回调已触发（隔离形态）', shutdownCalls === 1, `shutdownCalls=${shutdownCalls}`)

  // A-14 GET / 公开且无 token
  res = await fetch(`${base}/`)
  const html = await res.text()
  check('A-14 GET / → 200 text/html 不含 token', res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/html') && !html.includes(token), `ct=${res.headers.get('content-type')}`)

  // A-14b 页面 served 断言：GET / 下发的就是正式控制台页字节（行 5：四页签/主题锚/token 视图随服务端出页；
  // 2026-12-14 行 11：19ed316 浅色改版后深色锚 --bg:#111418 过期未随改版更新（存量失败），换现主题锚 --bg:#f7f4ee）
  check(
    'A-14b 正式页 served（四页签/深色锚/token 视图/零 innerHTML）',
    ['data-tab="overview"', 'data-tab="settings"', 'data-tab="materials"', 'data-tab="logs"', '--bg:#f7f4ee', '访问令牌', '保存并进入'].every((s) => html.includes(s)) && !/\.innerHTML\b/u.test(html),
    `len=${html.length}`,
  )

  // ingest/now：202 与 409
  res = await fetch(`${base}/api/ingest/now`, { method: 'POST', headers: auth })
  check('ingest/now 空闲 → 202 已触发', res.status === 202, `got ${res.status}`)
  scheduler.running = true
  res = await fetch(`${base}/api/ingest/now`, { method: 'POST', headers: auth })
  check('ingest/now 运行中 → 409', res.status === 409, `got ${res.status}`)
  scheduler.running = false

  // 未知键 ignored
  res = await fetch(`${base}/api/config`, { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ 'not.a.key': 1 }) })
  const ignBody = await res.json()
  check('未知键 → ignored:true', res.status === 200 && ignBody.results?.[0]?.ignored === true, JSON.stringify(ignBody))

  // A-16（隔离形态）：绑定仅环回——netstat 显示 127.0.0.1:PORT 无 0.0.0.0:PORT
  const lines = netstatLines(port)
  const loopback = lines.some((l) => l.includes(`127.0.0.1:${port}`))
  const wildcard = lines.some((l) => l.includes(`0.0.0.0:${port}`))
  check('A-16(隔离) 仅绑定 127.0.0.1 非通配', loopback && !wildcard, lines.join(' | ').slice(0, 200))
} finally {
  server.stop()
  await new Promise((r) => setTimeout(r, 300))
  // 只看 LISTENING（TIME_WAIT 是连接拆除态，属正常残留）
  const stillListening = netstatLines(port).some((l) => l.includes('LISTENING'))
  check('验证服已关、端口已释放', !stillListening, netstatLines(port).join(' | ').slice(0, 120))
  mock.close()
  rmSync(root, { recursive: true, force: true })
}

console.log(`\n冒烟结果：${passCount} PASS / ${failCount} FAIL`)
process.exit(failCount > 0 ? 1 : 0)
