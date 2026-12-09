import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'
import { ConfigError, loadConfig, type AppConfig } from './config.js'
import { LockHeldError, acquireServiceLock } from './lock.js'
import { initLogger, log } from './logger.js'
import { MessageQueue } from './queue.js'
import { startHeartbeat } from './heartbeat.js'
import { createGateway } from './gateway.js'
import { makeLlmConfig, type LlmConfig } from './llm.js'
import { HashIndex, SeenUrls } from './dedup.js'
import { startConsumer, type ConsumerDeps } from './consumer.js'
import { loadDotEnv } from './env.js'
import { IngestScheduler } from './scheduler.js'
import { createConsoleServer } from './console.js'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = join(repoRoot, 'data')

async function main(): Promise<void> {
  mkdirSync(dataDir, { recursive: true })
  loadDotEnv(repoRoot)
  initLogger(repoRoot)
  log(`鲸吞启动 · 仓库根 ${repoRoot}`)

  let config
  try {
    config = loadConfig(repoRoot)
  } catch (err) {
    if (err instanceof ConfigError) {
      log(`配置错误：${err.message}`)
      process.exit(1)
    }
    throw err
  }

  let lock
  try {
    lock = acquireServiceLock(dataDir)
  } catch (err) {
    if (err instanceof LockHeldError) {
      // 规格 A-6：第二实例 exit 2 并打印原因
      console.error(`[鲸吞] ${err.message}。同一时间只允许一个实例（防双开）。`)
      process.exit(2)
    }
    throw err
  }
  log(`服务锁已获取（PID ${process.pid}）`)

  const queue = new MessageQueue(dataDir)
  const stopHeartbeat = startHeartbeat(dataDir)

  let llm: LlmConfig
  try {
    llm = makeLlmConfig(config)
  } catch (err) {
    log(`⚠️ ${err instanceof Error ? err.message : String(err)}——素材照常入库，摘要/分类走 E6 降级`)
    llm = { baseUrl: '', apiKey: '', textModel: '', visionModel: '' }
  }

  const gateway = createGateway(config, queue, dataDir)

  try {
    await gateway.start()
    log('网关已启动')
  } catch (err) {
    log(`网关启动失败：${err instanceof Error ? err.message : String(err)}`)
    stopHeartbeat()
    lock.release()
    process.exit(1)
  }

  // M3 调度器：每日定时 + `同步` 指令触发 /wiki-ingest
  const scheduler = new IngestScheduler(
    config.mobsidianRoot,
    'claude',
    config.schedule.ingestCron,
    config.schedule.scope,
    join(repoRoot, 'logs'),
    (text) => gateway.reply(text),
    (line) => log(line),
  )
  gateway.attachScheduler(scheduler)
  log('调度器已挂载（每日定时 + 同步指令）')

  // W1 控制台（规格 C-1）：127.0.0.1:6178 固定端口，占用即失败不换口（B5）
  const configHolder: { current: AppConfig } = { current: config }
  const shutdown = (reason: string): void => {
    log(`收到 ${reason}，开始收尾`)
    void (async () => {
      gateway.stop()
      scheduler.stop()
      stopHeartbeat()
      lock.release()
      log('收尾完成，退出')
      process.exit(0)
    })()
  }
  const consoleServer = createConsoleServer({
    repoRoot,
    dataDir,
    port: 6178,
    configHolder,
    queue,
    scheduler,
    gateway,
    shutdown: () => shutdown('控制台重启请求'),
  })
  try {
    await consoleServer.start()
  } catch (err) {
    log(`控制台启动失败：${err instanceof Error ? err.message : String(err)}`)
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') log('端口 6178 被占用（EADDRINUSE）——不自动换端口，退出')
    gateway.stop()
    scheduler.stop()
    stopHeartbeat()
    lock.release()
    process.exit(1)
  }

  // M2 消费循环：登录就绪后启动（网关 start 返回即登录完成，长轮询在后台）
  const seen = new SeenUrls(dataDir)
  const hashes = new HashIndex(dataDir)
  // B7：配置整体替换引用、消费循环每读取取引用（getter）——控制台热生效后即刻可见，无半截态
  const consumerDeps: ConsumerDeps = {
    queue,
    dataDir,
    reply: (text: string) => gateway.reply(text),
    llm,
    seen,
    hashes,
    get config() {
      return configHolder.current
    },
  }
  startConsumer(consumerDeps)
  log('消费循环已启动（M2 提取闭环）')

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

void main()
