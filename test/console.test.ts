import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, utimesSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig, type AppConfig } from '../src/config.js'
import { createConsoleServer, type ConsoleHandle, type ConsoleScheduler } from '../src/console.js'
import type { ConfigHolder } from '../src/config-write.js'
import { MessageQueue } from '../src/queue.js'
import { initLogger } from '../src/logger.js'

// 测试 key 故意不带 sk- 前缀（避免触发密钥扫描模式），过滤逻辑按实际 key 串过滤
const TEST_KEY = 'TESTKEY-4f8a2b6c9d'

class FakeScheduler implements ConsoleScheduler {
  running = false
  ingestCalls: string[] = []
  scheduleCalls: string[] = []
  statusLine(): string {
    return this.running ? '管线：运行中' : '管线：从未运行'
  }
  isRunning(): boolean {
    return this.running
  }
  async ingestNow(reason: string): Promise<{ ok: boolean; summary: string }> {
    this.ingestCalls.push(reason)
    return { ok: true, summary: 'success' }
  }
  updateSchedule(cron: string, scope: string): void {
    this.scheduleCalls.push(`${cron}|${scope}`)
  }
}

interface TestEnv {
  root: string
  dataDir: string
  mobsRoot: string
  logDir: string
  configHolder: ConfigHolder
  server: ConsoleHandle
  base: string
  token: string
  scheduler: FakeScheduler
  shutdownFn: ReturnType<typeof vi.fn>
  configPath: string
  cleanup: () => void
}

function configYaml(mobsRoot: string, llmBaseUrl: string): string {
  return `# 鲸吞配置（测试夹具）
mobsidian_root: "${mobsRoot}"

schedule:
  ingest_cron: "0 22 * * *"   # 每日 22:00
  heartbeat: "09:00"
  scope: "测试范围指令"

dedup:
  window_days: 30

translate:
  enabled: true               # 英文自动翻译开关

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
  base_url: "${llmBaseUrl}"        # [T3 已拍板 测试端点]
  api_key_env: "WEKB_LLM_API_KEY"
  text_model: "Test-Model"
  vision_model: "Test-Model"
`
}

function writeMaterial(mobsRoot: string, name: string, created: string, status: string, contentType: string, body = '素材正文'): void {
  const dir = join(mobsRoot, '_raw', 'wechat')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, name),
    `---\ntitle: "${name}"\ncreated: "${created}"\nstatus: "${status}"\ncontent_type: "${contentType}"\n---\n\n${body}\n`,
    'utf8',
  )
}

async function makeEnv(
  opts: { llmBaseUrl?: string; withMaterials?: boolean; withCredentials?: boolean; watchdogRegistered?: boolean; online?: boolean } = {},
): Promise<TestEnv> {
  const root = mkdtempSync(join(tmpdir(), 'wekb-console-'))
  const dataDir = join(root, 'data')
  const mobsRoot = join(root, 'mobsidian').replace(/\\/gu, '/')
  const logDir = join(root, 'logs')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(logDir, { recursive: true })
  writeFileSync(join(root, 'config.yaml'), configYaml(mobsRoot, opts.llmBaseUrl ?? 'https://unused.example'), 'utf8')
  writeFileSync(join(logDir, 'bot.log'), '2026-12-09T10:00:00.000Z 第一行\n2026-12-09T10:00:01.000Z 第二行\n', 'utf8')
  writeFileSync(join(root, '.env'), `${'WEKB_LLM_API_KEY'}=${TEST_KEY}\n`, 'utf8')
  process.env['WEKB_LLM_API_KEY'] = TEST_KEY
  if (opts.withMaterials !== false) {
    writeMaterial(mobsRoot, '2026-12-08-Building effective agents.md', '2026-12-08T22:00:00.000Z', 'pending', 'article', '正文内容A')
    writeMaterial(mobsRoot, '2026-12-07-旧素材.md', '2026-12-07T10:00:00.000Z', 'needs-manual', 'note', '正文内容B')
  } else {
    // B3「目录为空」形态：目录存在但无素材
    mkdirSync(join(mobsRoot, '_raw', 'wechat'), { recursive: true })
  }
  if (opts.withCredentials) {
    writeFileSync(join(dataDir, 'credentials.json'), JSON.stringify({ user_id: 'abcdefgh12345', token: 't' }), 'utf8')
  }

  const cfg = loadConfig(root)
  const configHolder: ConfigHolder = { current: cfg }
  const scheduler = new FakeScheduler()
  const shutdownFn = vi.fn()
  const server = createConsoleServer({
    repoRoot: root,
    dataDir,
    port: 0,
    configHolder,
    queue: new MessageQueue(dataDir),
    scheduler,
    gateway: { isOnline: () => opts.online ?? true },
    shutdown: shutdownFn,
    logDir,
    watchdogProbe: async () => opts.watchdogRegistered ?? true,
  })
  await server.start()
  const token = readFileSync(join(dataDir, 'console-token'), 'utf8').trim()
  return {
    root,
    dataDir,
    mobsRoot,
    logDir,
    configHolder,
    server,
    base: `http://127.0.0.1:${server.port()}`,
    token,
    scheduler,
    shutdownFn,
    configPath: join(root, 'config.yaml'),
    cleanup: () => {
      server.stop()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

let env: TestEnv
let envs: TestEnv[]

beforeEach(() => {
  envs = []
})
afterEach(() => {
  for (const e of envs) e.cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function start(extra: Parameters<typeof makeEnv>[0] = {}): Promise<TestEnv> {
  const e = await makeEnv(extra)
  envs.push(e)
  return e
}

const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` })

async function api(e: TestEnv, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${e.base}${path}`, init)
}

/** 启一个本地 mock LLM（openai 兼容 /chat/completions），返回 [server, baseUrl]。 */
async function startMockLlm(handler: (reqBody: string) => { status: number; body: unknown }): Promise<{ server: Server; baseUrl: string; close: () => void }> {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c: Buffer) => (body += c.toString()))
    req.on('end', () => {
      const out = handler(body)
      res.writeHead(out.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(out.body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  return { server, baseUrl: `http://127.0.0.1:${port}`, close: () => server.close() }
}

describe('鉴权（A-1/A-2/A-3/A-14）', () => {
  it('A-1：无 token 访问 /api/status → 401', async () => {
    env = await start()
    const res = await api(env, '/api/status')
    expect(res.status).toBe(401)
    const body = (await res.json()) as { error: string }
    expect(typeof body.error).toBe('string')
  })

  it('A-2：错 token → 401', async () => {
    env = await start()
    const res = await api(env, '/api/status', { headers: bearer('x'.repeat(64)) })
    expect(res.status).toBe(401)
  })

  it('非 Bearer 形态（如查询参数带 token）→ 401', async () => {
    env = await start()
    const res = await api(env, `/api/status?token=${env.token}`)
    expect(res.status).toBe(401)
  })

  it('A-3：正确 Bearer → 200 且含规格字段', async () => {
    env = await start({ withCredentials: true })
    const res = await api(env, '/api/status', { headers: bearer(env.token) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    for (const key of ['online', 'uptime_s', 'heartbeat_age_s', 'backlog', 'today_done', 'materials_total', 'pipeline_line', 'bound_account_masked', 'llm_calls_today', 'watchdog']) {
      expect(key in body, `缺字段 ${key}`).toBe(true)
    }
    expect(body['materials_total']).toBe(2)
    expect(body['bound_account_masked']).toBe('abcdefgh***')
    expect(body['online']).toBe(true)
    const wd = body['watchdog'] as Record<string, unknown>
    expect(wd['registered']).toBe(true)
  })

  it('A-14：GET / 公开 200 text/html 且响应体不含 token 内容', async () => {
    env = await start()
    const res = await fetch(`${env.base}/`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    const text = await res.text()
    expect(text).not.toContain(env.token)
  })
})

describe('/api/status 细节', () => {
  it('心跳文件存在 → heartbeat_age_s 为小值；llm_calls_today 初始为 0', async () => {
    env = await start()
    const hb = join(env.dataDir, 'heartbeat')
    writeFileSync(hb, '')
    utimesSync(hb, new Date(), new Date())
    const body = (await (await api(env, '/api/status', { headers: bearer(env.token) })).json()) as Record<string, unknown>
    expect(body['heartbeat_age_s']).toBeLessThan(10)
    expect(body['llm_calls_today']).toBe(0)
  })

  it('心跳文件缺失 → heartbeat_age_s 为 null（不出现 Infinity）', async () => {
    env = await start()
    const body = (await (await api(env, '/api/status', { headers: bearer(env.token) })).json()) as Record<string, unknown>
    expect(body['heartbeat_age_s']).toBeNull()
  })

  it('队列积压/今日收录来自 queue.stats', async () => {
    env = await start()
    const queue = new MessageQueue(env.dataDir)
    const msgId = 'm1'
    queue.append({ msg_id: msgId, type: 'text' })
    queue.markState(msgId, 'text', 'done')
    queue.append({ msg_id: 'm2', type: 'url' })
    const body = (await (await api(env, '/api/status', { headers: bearer(env.token) })).json()) as Record<string, unknown>
    expect(body['backlog']).toBe(1)
    expect(body['today_done']).toBe(1)
  })
})

describe('/api/config GET（A-4/A-15 回读）', () => {
  it('A-4：api_key 恒为 {configured:true} 且响应不含 key 值', async () => {
    env = await start()
    const res = await api(env, '/api/config', { headers: bearer(env.token) })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain(TEST_KEY)
    const body = JSON.parse(text) as { config: Record<string, unknown>; hot_keys: string[] }
    const llm = body.config['llm'] as Record<string, unknown>
    expect(llm['api_key']).toEqual({ configured: true })
    expect(Array.isArray(body.hot_keys)).toBe(true)
    expect(body.hot_keys).toContain('dedup.window_days')
    expect(body.hot_keys).not.toContain('llm.base_url')
  })

  it('key 未配置 → configured:false', async () => {
    env = await start()
    delete process.env['WEKB_LLM_API_KEY']
    const body = (await (await api(env, '/api/config', { headers: bearer(env.token) })).json()) as { config: Record<string, unknown> }
    const llm = body.config['llm'] as Record<string, unknown>
    expect(llm['api_key']).toEqual({ configured: false })
    process.env['WEKB_LLM_API_KEY'] = TEST_KEY
  })
})

describe('/api/config PUT（A-5/A-6/A-15）', () => {
  it('A-5：改 dedup.window_days=45 → written+hot，GET 回读 45', async () => {
    env = await start()
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'dedup.window_days': 45 }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { results: Array<{ key: string; written: boolean; hot: boolean }> }
    expect(body.results[0]).toMatchObject({ key: 'dedup.window_days', written: true, hot: true })
    const readback = (await (await api(env, '/api/config', { headers: bearer(env.token) })).json()) as { config: Record<string, unknown> }
    expect((readback.config['dedup'] as Record<string, unknown>)['window_days']).toBe(45)
    // 热生效：内存配置引用同步更新
    expect(env.configHolder.current.dedup.windowDays).toBe(45)
  })

  it('A-6：window_days=999 → 400 且 error 含范围说明', async () => {
    env = await start()
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'dedup.window_days': 999 }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string; results: Array<{ key: string; error?: string }> }
    expect(body.error).toContain('校验失败')
    expect(JSON.stringify(body.results)).toContain('365')
  })

  it('A-15：PUT 后立即 GET，回读值等于写入值（原子写无半截态）', async () => {
    env = await start()
    await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'limits.ocr_min_chars': 55, 'translate.enabled': false }),
    })
    const body = (await (await api(env, '/api/config', { headers: bearer(env.token) })).json()) as { config: Record<string, unknown> }
    expect((body.config['limits'] as Record<string, unknown>)['ocr_min_chars']).toBe(55)
    expect((body.config['translate'] as Record<string, unknown>)['enabled']).toBe(false)
  })

  it('任一键校验失败 → 400 且整体不落盘', async () => {
    env = await start()
    const before = readFileSync(env.configPath, 'utf8')
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'dedup.window_days': 40, 'limits.image_max_mb': 500 }),
    })
    expect(res.status).toBe(400)
    expect(readFileSync(env.configPath, 'utf8')).toBe(before)
    expect(env.configHolder.current.dedup.windowDays).toBe(30)
  })

  it('请求体超 1MB → 413 JSON 错误体（不落盘）', async () => {
    env = await start()
    const before = readFileSync(env.configPath, 'utf8')
    const big = 'x'.repeat(1024 * 1024 + 1)
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'dedup.window_days': 40, pad: big }),
    })
    expect(res.status).toBe(413)
    const body = (await res.json()) as { error: string }
    expect(body.error).toContain('请求体过大')
    expect(readFileSync(env.configPath, 'utf8')).toBe(before)
  })

  it('未知键 → ignored:true，不影响其他键落盘', async () => {
    env = await start()
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'mobsidian_root': 'C:/x', 'dedup.window_days': 35 }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { results: Array<{ key: string; ignored?: boolean; written: boolean }> }
    expect(body.results.find((r) => r.key === 'mobsidian_root')?.ignored).toBe(true)
    expect(body.results.find((r) => r.key === 'dedup.window_days')?.written).toBe(true)
  })

  it('llm.base_url → written 但 hot:false（冷键写盘内存不换）', async () => {
    env = await start()
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'llm.base_url': 'https://api.example.com/v1' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { results: Array<{ key: string; hot: boolean }> }
    expect(body.results[0]).toMatchObject({ key: 'llm.base_url', written: true, hot: false })
    expect(readFileSync(env.configPath, 'utf8')).toContain('api.example.com')
    expect(env.configHolder.current.llm.baseUrl).not.toBe('https://api.example.com/v1')
  })

  it('llm.api_key → 写 .env、响应与结果不含 key 值、process.env 更新', async () => {
    env = await start()
    const newKey = 'NEWKEY-77aa88bb'
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'llm.api_key': newKey }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain(newKey)
    const envText = readFileSync(join(env.root, '.env'), 'utf8')
    expect(envText).toContain(`${'WEKB_LLM_API_KEY'}=${newKey}`)
    expect(process.env['WEKB_LLM_API_KEY']).toBe(newKey)
    process.env['WEKB_LLM_API_KEY'] = TEST_KEY
  })

  it('llm.api_key 空串 → 不改', async () => {
    env = await start()
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'llm.api_key': '' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { results: Array<{ key: string; written: boolean }> }
    expect(body.results[0]?.written).toBe(false)
    expect(readFileSync(join(env.root, '.env'), 'utf8')).toContain(TEST_KEY)
  })

  it('retry.backoff_seconds 三个元素越界 → 400 带原因', async () => {
    env = await start()
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'retry.backoff_seconds': [10, 60, 999] }),
    })
    expect(res.status).toBe(400)
  })

  it('schedule.ingest_cron 合法五字段 → hot:true 且调度器 updateSchedule 被调用', async () => {
    env = await start()
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'schedule.ingest_cron': '30 8 * * *' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { results: Array<{ key: string; hot: boolean }> }
    expect(body.results[0]?.hot).toBe(true)
    expect(env.scheduler.scheduleCalls).toHaveLength(1)
  })

  it('schedule.ingest_cron 六字段/越界分钟 → 400', async () => {
    env = await start()
    for (const bad of ['30 8 * *', '70 8 * * *', '30 25 * * *', '30 8 1 * *']) {
      const res = await api(env, '/api/config', {
        method: 'PUT',
        headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ 'schedule.ingest_cron': bad }),
      })
      expect(res.status, `cron ${bad} 应被拒`).toBe(400)
    }
  })

  it('schedule.scope 超 200 字符 → 400', async () => {
    env = await start()
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'schedule.scope': 'x'.repeat(201) }),
    })
    expect(res.status).toBe(400)
  })

  it('PUT 非法 JSON 体 → 400', async () => {
    env = await start()
    const res = await api(env, '/api/config', {
      method: 'PUT',
      headers: { ...bearer(env.token), 'Content-Type': 'application/json' },
      body: '{not json',
    })
    expect(res.status).toBe(400)
  })
})

describe('/api/llm/test（mock 上游）', () => {
  it('成功 → ok+model+latency_ms', async () => {
    const mock = await startMockLlm(() => ({ status: 200, body: { choices: [{ message: { content: 'OK' } }] } }))
    env = await start({ llmBaseUrl: mock.baseUrl })
    const res = await api(env, '/api/llm/test', { method: 'POST', headers: bearer(env.token) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; model: string; latency_ms: number }
    expect(body.ok).toBe(true)
    expect(body.model).toBe('Test-Model')
    expect(body.latency_ms).toBeGreaterThanOrEqual(0)
    mock.close()
  })

  it('上游 500 → 502 且错误不含 key；请求体 max_tokens=8', async () => {
    let seenBody = ''
    const mock = await startMockLlm((reqBody) => {
      seenBody = reqBody
      return { status: 500, body: { error: { message: `bad key ${TEST_KEY} leaked` } } }
    })
    env = await start({ llmBaseUrl: mock.baseUrl })
    const res = await api(env, '/api/llm/test', { method: 'POST', headers: bearer(env.token) })
    expect(res.status).toBe(502)
    const body = (await res.json()) as { error: string }
    expect(body.error).not.toContain(TEST_KEY)
    expect(body.error).toContain('500')
    expect(seenBody).toContain('"max_tokens":8')
    mock.close()
  })

  it('上游返回缺 choices → 502', async () => {
    const mock = await startMockLlm(() => ({ status: 200, body: { unexpected: true } }))
    env = await start({ llmBaseUrl: mock.baseUrl })
    const res = await api(env, '/api/llm/test', { method: 'POST', headers: bearer(env.token) })
    expect(res.status).toBe(502)
    mock.close()
  })

  it('配置不完整 → 502 人话错误', async () => {
    env = await start({ llmBaseUrl: 'https://unused.example' })
    delete process.env['WEKB_LLM_API_KEY']
    const res = await api(env, '/api/llm/test', { method: 'POST', headers: bearer(env.token) })
    expect(res.status).toBe(502)
    const body = (await res.json()) as { error: string }
    expect(body.error).toContain('配置不完整')
    process.env['WEKB_LLM_API_KEY'] = TEST_KEY
  })
})

describe('/api/materials（A-8/B3/B8）', () => {
  it('A-8：列表含 2026-12-08-Building effective agents.md 且带元数据', async () => {
    env = await start()
    const res = await api(env, '/api/materials', { headers: bearer(env.token) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { materials: Array<{ name: string; status: string; content_type: string; created: string; bytes: number }> }
    expect(body.materials.length).toBe(2)
    const target = body.materials.find((m) => m.name === '2026-12-08-Building effective agents.md')
    expect(target).toBeDefined()
    expect(target?.status).toBe('pending')
    expect(target?.content_type).toBe('article')
    expect(target?.created).toBe('2026-12-08T22:00:00.000Z')
    expect(target?.bytes).toBeGreaterThan(0)
    // created 倒序
    expect(body.materials[0]?.name).toBe('2026-12-08-Building effective agents.md')
  })

  it('详情 → frontmatter 文本 + 正文前 2000 字符', async () => {
    env = await start()
    const res = await api(env, `/api/materials/${encodeURIComponent('2026-12-08-Building effective agents.md')}`, { headers: bearer(env.token) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { name: string; frontmatter: string; body_preview: string }
    expect(body.frontmatter).toContain('status: "pending"')
    expect(body.body_preview).toContain('正文内容A')
    expect(body.body_preview.length).toBeLessThanOrEqual(2000)
  })

  it('B8：含 .. 或 / 或 \\ 的 name → 404（不做路径解析）', async () => {
    env = await start()
    for (const bad of ['..%2F..%2Fconfig.yaml', '..\\..\\config.yaml', 'a%2Fb.md', '..']) {
      const res = await api(env, `/api/materials/${bad}`, { headers: bearer(env.token) })
      expect(res.status, `name=${bad} 应 404`).toBe(404)
    }
  })

  it('不存在的 name → 404', async () => {
    env = await start()
    const res = await api(env, `/api/materials/${encodeURIComponent('不存在.md')}`, { headers: bearer(env.token) })
    expect(res.status).toBe(404)
  })

  it('B3：素材目录为空 → 空数组；目录不存在 → 404', async () => {
    const e = await start({ withMaterials: false })
    const res = await api(e, '/api/materials', { headers: bearer(e.token) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { materials: unknown[] }
    expect(body.materials).toEqual([])

    const e2 = await start({ withMaterials: false })
    rmSync(join(e2.mobsRoot, '_raw', 'wechat'), { recursive: true, force: true })
    const res2 = await api(e2, '/api/materials', { headers: bearer(e2.token) })
    expect(res2.status).toBe(404)
  })

  it('正文超 2000 字符 → body_preview 截断到 2000', async () => {
    const e = await start({ withMaterials: false })
    writeMaterial(e.mobsRoot, '2026-12-09-长文.md', '2026-12-09T00:00:00.000Z', 'pending', 'article', '字'.repeat(3000))
    const res = await api(e, `/api/materials/${encodeURIComponent('2026-12-09-长文.md')}`, { headers: bearer(e.token) })
    const body = (await res.json()) as { body_preview: string }
    expect(body.body_preview.length).toBe(2000)
  })
})

describe('/api/logs（A-9/A-10/A-11/B4）', () => {
  it('A-9：bot 日志尾部 ≤200 行', async () => {
    env = await start()
    for (let i = 0; i < 250; i++) appendFileSync(join(env.logDir, 'bot.log'), `line-${i}\n`, 'utf8')
    const res = await api(env, '/api/logs/bot', { headers: bearer(env.token) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { name: string; lines: string[] }
    expect(body.name).toBe('bot')
    expect(body.lines.length).toBe(200)
    expect(body.lines[0]).toBe('line-50')
    expect(body.lines[body.lines.length - 1]).toBe('line-249')
  })

  it('A-10：非白名单 → 404', async () => {
    env = await start()
    const res = await api(env, '/api/logs/evil', { headers: bearer(env.token) })
    expect(res.status).toBe(404)
  })

  it('A-11：路径穿越形态 → 404', async () => {
    env = await start()
    const res = await api(env, '/api/logs/..%2F..%2Fconfig.yaml', { headers: bearer(env.token) })
    expect(res.status).toBe(404)
  })

  it('B4：文件不存在 → lines 空数组（不 500）', async () => {
    env = await start()
    const res = await api(env, '/api/logs/watchdog', { headers: bearer(env.token) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { lines: string[] }
    expect(body.lines).toEqual([])
  })
})

describe('/api/service/restart（A-12）', () => {
  it('A-12：无 X-Confirm → 403', async () => {
    env = await start()
    const res = await api(env, '/api/service/restart', { method: 'POST', headers: bearer(env.token) })
    expect(res.status).toBe(403)
    expect(env.shutdownFn).not.toHaveBeenCalled()
  })

  it('X-Confirm 值错误 → 403', async () => {
    env = await start()
    const res = await api(env, '/api/service/restart', { method: 'POST', headers: { ...bearer(env.token), 'X-Confirm': 'yes' } })
    expect(res.status).toBe(403)
  })

  it('带 X-Confirm: restart → 202，1 秒后触发 shutdown', async () => {
    vi.useFakeTimers()
    env = await start()
    const res = await api(env, '/api/service/restart', { method: 'POST', headers: { ...bearer(env.token), 'X-Confirm': 'restart' } })
    expect(res.status).toBe(202)
    const body = (await res.json()) as { message: string }
    expect(body.message).toContain('watchdog')
    expect(env.shutdownFn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(env.shutdownFn).toHaveBeenCalledTimes(1)
    expect(env.shutdownFn.mock.calls[0]?.[0]).toBeTruthy()
  })
})

describe('/api/ingest/now（C-11）', () => {
  it('空闲 → 202 已触发并后台调用 ingestNow（手动）', async () => {
    env = await start()
    const res = await api(env, '/api/ingest/now', { method: 'POST', headers: bearer(env.token) })
    expect(res.status).toBe(202)
    const body = (await res.json()) as { message: string }
    expect(body.message).toBe('已触发')
    await vi.waitFor(() => expect(env.scheduler.ingestCalls).toEqual(['手动']))
  })

  it('运行中 → 409', async () => {
    env = await start()
    env.scheduler.running = true
    const res = await api(env, '/api/ingest/now', { method: 'POST', headers: bearer(env.token) })
    expect(res.status).toBe(409)
    expect(env.scheduler.ingestCalls).toHaveLength(0)
  })
})

describe('token 生命周期（B6）', () => {
  it('token 文件为 64 字符 hex', async () => {
    env = await start()
    expect(env.token).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('token 文件被删 → 同目录重启重新生成新 token（B6）', async () => {
    env = await start()
    const oldToken = env.token
    env.server.stop()
    rmSync(join(env.dataDir, 'console-token'))
    const server2 = createConsoleServer({
      repoRoot: env.root,
      dataDir: env.dataDir,
      port: 0,
      configHolder: env.configHolder,
      queue: new MessageQueue(env.dataDir),
      scheduler: env.scheduler,
      gateway: { isOnline: () => true },
      shutdown: env.shutdownFn,
      logDir: env.logDir,
      watchdogProbe: async () => true,
    })
    await server2.start()
    envs.push({ ...env, server: server2, base: `http://127.0.0.1:${server2.port()}` })
    const newToken = readFileSync(join(env.dataDir, 'console-token'), 'utf8').trim()
    expect(newToken).toMatch(/^[0-9a-f]{64}$/u)
    expect(newToken).not.toBe(oldToken)
  })

  it('空 token 文件 → 重新生成', async () => {
    env = await start()
    writeFileSync(join(env.dataDir, 'console-token'), '', 'utf8')
    const server2 = createConsoleServer({
      repoRoot: env.root,
      dataDir: env.dataDir,
      port: 0,
      configHolder: env.configHolder,
      queue: new MessageQueue(env.dataDir),
      scheduler: env.scheduler,
      gateway: { isOnline: () => true },
      shutdown: env.shutdownFn,
      logDir: env.logDir,
      watchdogProbe: async () => true,
    })
    await server2.start()
    envs.push({ ...env, server: server2, base: `http://127.0.0.1:${server2.port()}` })
    expect(readFileSync(join(env.dataDir, 'console-token'), 'utf8').trim()).toMatch(/^[0-9a-f]{64}$/u)
  })
})

describe('端口与杂项', () => {
  it('port=0 → 系统分配端口且 server.port() 返回真实值', async () => {
    env = await start()
    expect(env.server.port()).toBeGreaterThan(0)
  })

  it('EADDRINUSE → start() reject', async () => {
    env = await start()
    const cfg = loadConfig(env.root)
    const holder: ConfigHolder = { current: cfg }
    const second = createConsoleServer({
      repoRoot: env.root,
      dataDir: env.dataDir,
      port: env.server.port(),
      configHolder: holder,
      queue: new MessageQueue(env.dataDir),
      scheduler: new FakeScheduler(),
      gateway: { isOnline: () => true },
      shutdown: () => undefined,
      logDir: env.logDir,
      watchdogProbe: async () => false,
    })
    await expect(second.start()).rejects.toMatchObject({ code: 'EADDRINUSE' })
  })

  it('未知 /api/* 路径（带有效 token）→ 404；未鉴权 → 401', async () => {
    env = await start()
    expect((await api(env, '/api/unknown', { headers: bearer(env.token) })).status).toBe(404)
    expect((await api(env, '/api/unknown')).status).toBe(401)
  })

  it('watchdog 探针 false → registered:false', async () => {
    env = await start({ watchdogRegistered: false, online: false })
    const body = (await (await api(env, '/api/status', { headers: bearer(env.token) })).json()) as Record<string, unknown>
    expect((body['watchdog'] as Record<string, unknown>)['registered']).toBe(false)
    expect(body['online']).toBe(false)
  })
})
