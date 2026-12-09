import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'

export interface AppConfig {
  mobsidianRoot: string
  schedule: { ingestCron: string; heartbeat: string; scope: string }
  dedup: { windowDays: number }
  limits: { imageMaxMb: number; ocrMinChars: number; bodyMinChars: number; fetchTimeoutS: number }
  retry: { backoffSeconds: number[] }
  watchdog: { checkIntervalS: number; heartbeatStaleS: number }
  llm: { baseUrl: string; apiKeyEnv: string; textModel: string; visionModel: string }
  translate: { enabled: boolean }
  agent: { enabled: boolean }
  kb: { inboxDir: string }
}

export class ConfigError extends Error {}

/**
 * 解析 config.yaml（规格 §5.5 v1.1）。
 * 本人身份不再由 config 提供：扫码授权时自动采集 ilink_user_id 存 data/credentials.json。
 */
export function loadConfig(repoRoot: string): AppConfig {
  const raw = parse(readFileSync(join(repoRoot, 'config.yaml'), 'utf8')) as Record<string, unknown>
  const mobRoot = String(raw['mobsidian_root'] ?? '')
  if (!mobRoot) throw new ConfigError('config.yaml 的 mobsidian_root 为空')
  const limits = (raw['limits'] ?? {}) as Record<string, number>
  const retry = (raw['retry'] ?? {}) as Record<string, unknown>
  const watchdog = (raw['watchdog'] ?? {}) as Record<string, number>
  const llm = (raw['llm'] ?? {}) as Record<string, string>
  const dedup = (raw['dedup'] ?? {}) as Record<string, number>
  const translate = (raw['translate'] ?? {}) as Record<string, boolean>
  const agent = (raw['agent'] ?? {}) as Record<string, boolean>
  const kb = (raw['kb'] ?? {}) as Record<string, string>
  const schedule = (raw['schedule'] ?? {}) as Record<string, string>
  return {
    mobsidianRoot: mobRoot,
    schedule: {
      ingestCron: String(schedule['ingest_cron'] ?? '0 22 * * *'),
      heartbeat: String(schedule['heartbeat'] ?? '09:00'),
      scope: String(
        schedule['scope'] ??
          '全队列消化模式：优先处理 _raw/wechat/ 的新增微信素材，然后继续处理队列剩余项，接近上下文极限前持久化队列续跑。不要向用户询问处理范围，直接按此执行',
      ),
    },
    dedup: { windowDays: Number(dedup['window_days'] ?? 30) },
    translate: { enabled: translate['enabled'] !== false },
    agent: { enabled: agent['enabled'] === true },
    kb: { inboxDir: String(kb['inbox_dir'] ?? '收件箱') },
    limits: {
      imageMaxMb: Number(limits['image_max_mb'] ?? 20),
      ocrMinChars: Number(limits['ocr_min_chars'] ?? 10),
      bodyMinChars: Number(limits['body_min_chars'] ?? 200),
      fetchTimeoutS: Number(limits['fetch_timeout_s'] ?? 20),
    },
    retry: { backoffSeconds: (retry['backoff_seconds'] as number[] | undefined) ?? [10, 60, 300] },
    watchdog: {
      checkIntervalS: Number(watchdog['check_interval_s'] ?? 300),
      heartbeatStaleS: Number(watchdog['heartbeat_stale_s'] ?? 180),
    },
    llm: {
      baseUrl: String(llm['base_url'] ?? ''),
      apiKeyEnv: String(llm['api_key_env'] ?? 'WEKB_LLM_API_KEY'),
      textModel: String(llm['text_model'] ?? ''),
      visionModel: String(llm['vision_model'] ?? ''),
    },
  }
}
