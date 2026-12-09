import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { loadConfig, type AppConfig } from './config.js'

/**
 * 控制台配置写入（规格 §5.2/§6 B7）：
 * 校验全部键 → config.yaml 临时文件+rename 原子写（yaml round-trip 保留注释）
 * + llm.api_key 写 .env（原子写）→ 冷键回填内存旧值 → 整体替换配置引用（消费循环每读取引用，无半截态）。
 */

export interface ConfigKeyResult {
  key: string
  written: boolean
  hot: boolean
  error?: string
  ignored?: boolean
}

export interface ConfigHolder {
  current: AppConfig
}

export interface ScheduleTarget {
  updateSchedule(cron: string, scope: string): void
}

export interface ApplyOutcome {
  ok: boolean
  results: ConfigKeyResult[]
}

/** 热生效键（规格 C-6）；其余可写键（llm.base_url/text_model/vision_model）写盘但需重启。 */
export const HOT_KEYS = [
  'dedup.window_days',
  'limits.image_max_mb',
  'limits.ocr_min_chars',
  'limits.body_min_chars',
  'limits.fetch_timeout_s',
  'retry.backoff_seconds',
  'translate.enabled',
  'schedule.ingest_cron',
  'schedule.scope',
] as const

const HOT_KEY_SET = new Set<string>(HOT_KEYS)

const YAML_PATHS: Record<string, string[]> = {
  'llm.base_url': ['llm', 'base_url'],
  'llm.text_model': ['llm', 'text_model'],
  'llm.vision_model': ['llm', 'vision_model'],
  'dedup.window_days': ['dedup', 'window_days'],
  'limits.image_max_mb': ['limits', 'image_max_mb'],
  'limits.ocr_min_chars': ['limits', 'ocr_min_chars'],
  'limits.body_min_chars': ['limits', 'body_min_chars'],
  'limits.fetch_timeout_s': ['limits', 'fetch_timeout_s'],
  'retry.backoff_seconds': ['retry', 'backoff_seconds'],
  'translate.enabled': ['translate', 'enabled'],
  'schedule.ingest_cron': ['schedule', 'ingest_cron'],
  'schedule.scope': ['schedule', 'scope'],
}

function intInRange(value: unknown, lo: number, hi: number): string | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return '需为整数'
  if (value < lo || value > hi) return `需在 ${lo}–${hi} 范围内`
  return null
}

function validCron(value: string): string | null {
  const fields = value.trim().split(/\s+/u)
  if (fields.length !== 5) return '需为五字段 cron（分 时 * * *）'
  const minute = fields[0]
  const hour = fields[1]
  if (fields[2] !== '*' || fields[3] !== '*' || fields[4] !== '*') return '仅支持「分 时 * * *」形态（后三段为 *）'
  if (minute === undefined || hour === undefined || !/^\d+$/u.test(minute) || !/^\d+$/u.test(hour)) return '分钟/小时需为数字'
  const minuteN = Number(minute)
  const hourN = Number(hour)
  if (minuteN < 0 || minuteN > 59) return '分钟需在 0–59'
  if (hourN < 0 || hourN > 23) return '小时需在 0–23'
  return null
}

function validateKey(key: string, value: unknown): string | null {
  switch (key) {
    case 'llm.base_url': {
      if (typeof value !== 'string' || !value.startsWith('https://')) return '需为 https:// 开头的字符串'
      try {
        if (!new URL(value).hostname) return '需为含主机名的合法 URL'
      } catch {
        return '需为合法 URL'
      }
      return null
    }
    case 'llm.api_key':
      if (typeof value !== 'string') return '需为字符串'
      return null
    case 'llm.text_model':
    case 'llm.vision_model':
      if (typeof value !== 'string' || value.trim().length === 0) return '需为非空字符串'
      return null
    case 'dedup.window_days':
      return intInRange(value, 1, 365)
    case 'limits.image_max_mb':
      return intInRange(value, 1, 100)
    case 'limits.ocr_min_chars':
      return intInRange(value, 0, 1000)
    case 'limits.body_min_chars':
      return intInRange(value, 0, 10000)
    case 'limits.fetch_timeout_s':
      return intInRange(value, 5, 120)
    case 'translate.enabled':
      if (typeof value !== 'boolean') return '需为布尔值'
      return null
    case 'retry.backoff_seconds': {
      if (!Array.isArray(value) || value.length !== 3) return '需为含 3 个整数的数组'
      for (const item of value) {
        const msg = intInRange(item, 1, 600)
        if (msg) return `每个元素${msg}`
      }
      return null
    }
    case 'schedule.ingest_cron':
      if (typeof value !== 'string') return '需为字符串'
      return validCron(value)
    case 'schedule.scope':
      if (typeof value !== 'string') return '需为字符串'
      if (value.length > 200) return '长度需 ≤200 字符'
      return null
    default:
      return null
  }
}

/** config.yaml round-trip 原子写：parseDocument 保留注释，setIn 更新值，临时文件+rename。 */
function writeYamlAtomically(repoRoot: string, updates: Map<string, unknown>): void {
  const path = join(repoRoot, 'config.yaml')
  const doc = parseDocument(readFileSync(path, 'utf8'))
  if (doc.errors.length > 0) throw new Error('config.yaml 当前无法解析，拒绝写入（防覆盖外部改动）')
  for (const [key, value] of updates) {
    const ypath = YAML_PATHS[key]
    if (!ypath) continue
    doc.setIn(ypath, value)
  }
  const tmp = path + '.tmp'
  writeFileSync(tmp, doc.toString(), 'utf8')
  renameSync(tmp, path)
}

/** .env 键值原子写：存在则整行替换，否则追加；值不落日志。 */
function upsertEnvKey(repoRoot: string, key: string, value: string): void {
  const path = join(repoRoot, '.env')
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : []
  const lineRe = new RegExp(`^\\s*${key}\\s*=`)
  let found = false
  const out = lines.map((line) => {
    if (lineRe.test(line)) {
      found = true
      return `${key}=${value}`
    }
    return line
  })
  if (!found) out.push(`${key}=${value}`)
  const tmp = path + '.tmp'
  writeFileSync(tmp, out.join('\n'), 'utf8')
  renameSync(tmp, path)
}

/**
 * 部分更新配置（规格 §5.2）：任一键校验失败 → 整体不落盘（PRD §5.3「校验失败逐字段报错不落盘」）；
 * 未知键忽略并标 ignored；llm.api_key 空串=不改。
 */
export function applyConfigUpdate(opts: {
  repoRoot: string
  configHolder: ConfigHolder
  scheduler: ScheduleTarget | null
  updates: Record<string, unknown>
}): ApplyOutcome {
  const { repoRoot, configHolder, scheduler, updates } = opts
  const results: ConfigKeyResult[] = []
  const toWriteYaml = new Map<string, unknown>()
  let apiKeyValue: string | null = null
  let hasError = false

  for (const [key, value] of Object.entries(updates)) {
    if (key !== 'llm.api_key' && !(key in YAML_PATHS)) {
      results.push({ key, written: false, hot: false, ignored: true })
      continue
    }
    const error = validateKey(key, value)
    if (error !== null) {
      results.push({ key, written: false, hot: false, error })
      hasError = true
      continue
    }
    if (key === 'llm.api_key') {
      if (typeof value === 'string' && value.length > 0) apiKeyValue = value
      results.push({ key, written: apiKeyValue !== null, hot: false })
      continue
    }
    toWriteYaml.set(key, value)
    results.push({ key, written: true, hot: HOT_KEY_SET.has(key) })
  }

  if (hasError) return { ok: false, results }

  if (toWriteYaml.size > 0) {
    writeYamlAtomically(repoRoot, toWriteYaml)
    // 冷键（mobsidian_root / llm.*）回填内存旧值：磁盘新值等重启生效（规格 C-6）
    const fresh = loadConfig(repoRoot)
    const cur = configHolder.current
    configHolder.current = {
      ...fresh,
      mobsidianRoot: cur.mobsidianRoot,
      llm: { ...fresh.llm, baseUrl: cur.llm.baseUrl, textModel: cur.llm.textModel, visionModel: cur.llm.visionModel },
    }
    scheduler?.updateSchedule(configHolder.current.schedule.ingestCron, configHolder.current.schedule.scope)
  }
  if (apiKeyValue !== null) {
    const envName = configHolder.current.llm.apiKeyEnv
    upsertEnvKey(repoRoot, envName, apiKeyValue)
    // 供 /api/llm/test 读「当前已保存」的 key（消费侧 LlmConfig 仍需重启才换）
    process.env[envName] = apiKeyValue
  }

  return { ok: true, results }
}
