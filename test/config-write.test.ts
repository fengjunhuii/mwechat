import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyConfigUpdate, HOT_KEYS, type ConfigHolder } from '../src/config-write.js'
import { loadConfig, type AppConfig } from '../src/config.js'

const CONFIG = `# 鲸吞配置（round-trip 夹具）
mobsidian_root: "C:/tmp/mobs"

schedule:
  ingest_cron: "0 22 * * *"   # 每日 22:00
  heartbeat: "09:00"
  scope: "原范围"

dedup:
  window_days: 30             # 去重窗口

translate:
  enabled: true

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
  base_url: "https://api.test.cn/v1"   # [T3 已拍板]
  api_key_env: "WEKB_LLM_API_KEY"
  text_model: "Model-A"
  vision_model: "Model-B"
`

let root: string
let holder: ConfigHolder

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'wekb-cfgw-'))
  writeFileSync(join(root, 'config.yaml'), CONFIG, 'utf8')
  const cfg = loadConfig(root)
  holder = { current: cfg }
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('yaml round-trip（注释保留）', () => {
  it('PUT 后未改动键的注释原样保留', () => {
    const out = applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { 'dedup.window_days': 60 } })
    expect(out.ok).toBe(true)
    const text = readFileSync(join(root, 'config.yaml'), 'utf8')
    expect(text).toContain('# 鲸吞配置（round-trip 夹具）')
    expect(text).toContain('# 每日 22:00')
    expect(text).toContain('# 去重窗口')
    expect(text).toContain('# [T3 已拍板]')
    expect(text).toContain('window_days: 60')
  })

  it('改动 llm.base_url（行尾带注释的键）后值更新', () => {
    const out = applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { 'llm.base_url': 'https://api.new.cn/v1' } })
    expect(out.ok).toBe(true)
    const text = readFileSync(join(root, 'config.yaml'), 'utf8')
    expect(text).toContain('base_url: "https://api.new.cn/v1"')
    const cfg = loadConfig(root)
    expect(cfg.llm.baseUrl).toBe('https://api.new.cn/v1')
  })

  it('retry.backoff_seconds 数组写入可读回', () => {
    const out = applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { 'retry.backoff_seconds': [5, 15, 120] } })
    expect(out.ok).toBe(true)
    expect(loadConfig(root).retry.backoffSeconds).toEqual([5, 15, 120])
  })
})

describe('热/冷边界与引用替换（B7）', () => {
  it('热键：内存引用整体替换为新值', () => {
    applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { 'translate.enabled': false, 'limits.ocr_min_chars': 3 } })
    expect(holder.current.translate.enabled).toBe(false)
    expect(holder.current.limits.ocrMinChars).toBe(3)
  })

  it('冷键：写盘但内存保持旧值（需重启生效）', () => {
    applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { 'llm.text_model': 'Model-Z', 'llm.vision_model': 'Model-Y' } })
    expect(holder.current.llm.textModel).toBe('Model-A')
    expect(holder.current.llm.visionModel).toBe('Model-B')
    const disk = loadConfig(root)
    expect(disk.llm.textModel).toBe('Model-Z')
    expect(disk.llm.visionModel).toBe('Model-Y')
  })

  it('混合热冷键：热键生效、冷键保持、盘上全部新值', () => {
    applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { 'dedup.window_days': 90, 'llm.base_url': 'https://api.mixed.cn/v1' } })
    expect(holder.current.dedup.windowDays).toBe(90)
    expect(holder.current.llm.baseUrl).toBe('https://api.test.cn/v1')
    const disk = loadConfig(root)
    expect(disk.dedup.windowDays).toBe(90)
    expect(disk.llm.baseUrl).toBe('https://api.mixed.cn/v1')
  })

  it('调度器 updateSchedule 收到热刷新后的 cron/scope', () => {
    const calls: string[] = []
    applyConfigUpdate({
      repoRoot: root,
      configHolder: holder,
      scheduler: { updateSchedule: (cron, scope) => calls.push(`${cron}|${scope}`) },
      updates: { 'schedule.ingest_cron': '15 7 * * *', 'schedule.scope': '新范围' },
    })
    expect(calls).toEqual(['15 7 * * *|新范围'])
    expect(holder.current.schedule.ingestCron).toBe('15 7 * * *')
    expect(holder.current.schedule.scope).toBe('新范围')
  })
})

describe('.env 原子写', () => {
  it('已有键整行替换、保留其他行', () => {
    writeFileSync(join(root, '.env'), 'OTHER_VAR=1\nWEKB_LLM_API_KEY=old-key\n# 注释行\n', 'utf8')
    applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { 'llm.api_key': 'fresh-key' } })
    const text = readFileSync(join(root, '.env'), 'utf8')
    expect(text).toContain('OTHER_VAR=1')
    expect(text).toContain('WEKB_LLM_API_KEY=fresh-key')
    expect(text).not.toContain('old-key')
    expect(text).toContain('# 注释行')
  })

  it('无 .env 时创建并写入', () => {
    applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { 'llm.api_key': 'new-file-key' } })
    expect(readFileSync(join(root, '.env'), 'utf8')).toContain('WEKB_LLM_API_KEY=new-file-key')
  })
})

describe('校验全表（§5.2 边界两侧）', () => {
  const cases: Array<{ key: string; ok: Array<unknown>; bad: Array<unknown> }> = [
    { key: 'dedup.window_days', ok: [1, 365], bad: [0, 366, 1.5, '30'] },
    { key: 'limits.image_max_mb', ok: [1, 100], bad: [0, 101] },
    { key: 'limits.ocr_min_chars', ok: [0, 1000], bad: [-1, 1001] },
    { key: 'limits.body_min_chars', ok: [0, 10000], bad: [-1, 10001] },
    { key: 'limits.fetch_timeout_s', ok: [5, 120], bad: [4, 121] },
    { key: 'translate.enabled', ok: [true, false], bad: ['true', 1] },
    { key: 'llm.base_url', ok: ['https://a.b'], bad: ['http://a.b', 'https://', 123] },
    { key: 'llm.text_model', ok: ['m'], bad: ['', '   '] },
    { key: 'llm.vision_model', ok: ['m'], bad: [''] },
    { key: 'schedule.scope', ok: ['x', 'x'.repeat(200)], bad: ['x'.repeat(201)] },
  ]

  for (const c of cases) {
    for (const v of c.ok) {
      it(`${c.key} = ${JSON.stringify(v).slice(0, 20)} → 通过`, () => {
        const out = applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { [c.key]: v } })
        expect(out.ok).toBe(true)
        expect(out.results[0]?.written).toBe(true)
      })
    }
    for (const v of c.bad) {
      it(`${c.key} = ${JSON.stringify(v).slice(0, 20)} → 400`, () => {
        const out = applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { [c.key]: v } })
        expect(out.ok).toBe(false)
        expect(out.results[0]?.error).toBeTruthy()
      })
    }
  }

  it('retry.backoff_seconds：3 个 1–600 整数通过；长度/类型/越界拒绝', () => {
    const okCall = () => applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { 'retry.backoff_seconds': [1, 600, 300] } })
    expect(okCall().ok).toBe(true)
    for (const bad of [[1, 2], [1, 2, 3, 4], [0, 60, 300], [10, 60, 601], ['10', 60, 300]]) {
      const out = applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { 'retry.backoff_seconds': bad } })
      expect(out.ok, JSON.stringify(bad)).toBe(false)
    }
  })

  it('校验失败时不落盘（全部键原子语义）', () => {
    const before = readFileSync(join(root, 'config.yaml'), 'utf8')
    const out = applyConfigUpdate({ repoRoot: root, configHolder: holder, scheduler: null, updates: { 'schedule.scope': '合法', 'llm.base_url': 'http://bad' } })
    expect(out.ok).toBe(false)
    expect(readFileSync(join(root, 'config.yaml'), 'utf8')).toBe(before)
  })
})

describe('HOT_KEYS 清单（契约 hot_keys 一致性）', () => {
  it('包含 C-6 热清单的可 PUT 键、不含冷键', () => {
    expect(HOT_KEYS).toContain('dedup.window_days')
    expect(HOT_KEYS).toContain('limits.image_max_mb')
    expect(HOT_KEYS).toContain('limits.ocr_min_chars')
    expect(HOT_KEYS).toContain('limits.body_min_chars')
    expect(HOT_KEYS).toContain('limits.fetch_timeout_s')
    expect(HOT_KEYS).toContain('retry.backoff_seconds')
    expect(HOT_KEYS).toContain('translate.enabled')
    expect(HOT_KEYS).toContain('schedule.ingest_cron')
    expect(HOT_KEYS).toContain('schedule.scope')
    expect(HOT_KEYS).not.toContain('llm.base_url')
    expect(HOT_KEYS).not.toContain('llm.api_key')
  })
})
