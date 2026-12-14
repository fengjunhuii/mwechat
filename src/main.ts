import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { isSea } from 'node:sea'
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
import { buildPathsPayload, resolveRepoRoot } from './paths.js'

// 行 11（规格 06 §2）：exe 模式数据根 = EXE 所在目录；WEKB_REPO_ROOT 为测试/高级覆盖。
// dev 锚用 process.argv[1]（tsx src/main.ts / node dist/main.js 两条启动链 cwd 均为仓库根）——
// 不能用 import.meta.url：esbuild 会把它提升为 bundle 顶层 var，SEA 冻结环境无 __filename，加载即崩
const exeMode = isSea()
const scriptPath = resolve(process.argv[1] ?? process.cwd())
const repoRoot = resolveRepoRoot({
  isSea: exeMode,
  execPath: process.execPath,
  moduleDir: dirname(scriptPath),
  envOverride: process.env.WEKB_REPO_ROOT,
})
const dataDir = join(repoRoot, 'data')
const CONSOLE_PORT = 6178
const CONSOLE_URL = `http://127.0.0.1:${CONSOLE_PORT}`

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
      // 规格 A-6：第二实例 exit 2 并打印原因；E-2：exe 模式补开浏览器控制台（双击误触场景）
      console.error(`[鲸吞] ${err.message}。同一时间只允许一个实例（防双开）。`)
      if (exeMode) openConsoleInBrowser()
      process.exit(2)
    }
    throw err
  }
  log(`服务锁已获取（PID ${process.pid}）`)

  const pathsPayload = buildPathsPayload({
    mode: exeMode ? 'exe' : 'dev',
    execPath: process.execPath,
    root: repoRoot,
    mobsidianRoot: config.mobsidianRoot,
    port: CONSOLE_PORT,
  })
  log('路径清单：')
  log(`  配置 ${pathsPayload.config}｜密钥 ${pathsPayload.env}`)
  log(`  数据 ${pathsPayload.data}｜日志 ${pathsPayload.logs}`)
  log(`  知识库 ${pathsPayload.kb_root}`)
  log(`  控制台 ${pathsPayload.console_url}`)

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
    port: CONSOLE_PORT,
    pathsPayload,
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

  // E-3：exe 模式控制台就绪后自动开浏览器（WEKB_NO_BROWSER=1 跳过，见 openConsoleInBrowser）
  if (exeMode) {
    log(`控制台已就绪，浏览器打开 ${CONSOLE_URL}`)
    openConsoleInBrowser()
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

  // 2026-12-14 排查：两个实例无痕静默死亡（watchdog stdio:'ignore' 丢弃 stderr，未处理拒绝在 Node 15+ 默认杀进程）
  process.on('unhandledRejection', (reason) => {
    log(`⚠️ 未处理的 Promise 拒绝（已兜底，服务继续运行）：${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`)
  })
  process.on('uncaughtException', (err) => {
    log(`‼️ 未捕获异常，收尾退出：${err.stack ?? err.message}`)
    try {
      gateway.stop()
      scheduler.stop()
      stopHeartbeat()
      lock.release()
    } catch {
      // 收尾失败也必须退出，避免半死状态被 watchdog 误判健康
    }
    process.exit(1)
  })
}

function openConsoleInBrowser(): void {
  // E-3 测试逃逸口：WEKB_NO_BROWSER=1 不弹浏览器（冒烟/无人值守用）
  if (process.env.WEKB_NO_BROWSER === '1') return
  const child = spawn('cmd.exe', ['/c', 'start', '', CONSOLE_URL], { detached: true, stdio: 'ignore', windowsHide: true })
  child.unref()
}

void main()
