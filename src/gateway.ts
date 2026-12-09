import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import QRCode from 'qrcode'
import { CDN_BASE_URL, downloadMediaFromCdn, IlinkApi, type IlinkCredentials } from './ilink-client.js'
import type { AppConfig } from './config.js'
import { log } from './logger.js'
import type { MessageQueue } from './queue.js'
import { buildHelpReply, buildStatusReply } from './commands.js'
import type { IngestScheduler } from './scheduler.js'

const URL_PATTERN = /https?:\/\/\S+/
const QR_LOGIN_TIMEOUT_S = 480
const QR_MAX_REFRESHES = 10

export interface GatewayHandle {
  start: () => Promise<void>
  stop: () => void
  /** 向授权账号发送文本（使用最近一次消息的 context_token；超 24h 窗口会失败并记日志）。 */
  reply: (text: string) => Promise<void>
  /** M3：挂载调度器后 `状态` 显示管线行、`同步` 可手动触发（未挂载时保持 M1 行为）。 */
  attachScheduler: (s: IngestScheduler) => void
  /** W1 控制台：登录就绪且未停机（api 客户端在位）。 */
  isOnline: () => boolean
}

interface IlinkMessageLike {
  message_id?: string
  seq?: number
  context_token: string
  from_user_id: string
  item_list?: Array<Record<string, unknown> & { type: number }>
}

function loadCredentials(dataDir: string): IlinkCredentials | null {
  const path = join(dataDir, 'credentials.json')
  if (!existsSync(path)) return null
  try {
    const creds = JSON.parse(readFileSync(path, 'utf8')) as IlinkCredentials
    return creds.token ? creds : null
  } catch {
    return null
  }
}

/** 凭证写盘：临时文件 + rename 原子替换（红线：状态文件不许直接覆盖写）。 */
function saveCredentials(dataDir: string, creds: IlinkCredentials): void {
  const path = join(dataDir, 'credentials.json')
  const tmp = path + '.tmp'
  writeFileSync(tmp, JSON.stringify(creds, null, 2), 'utf8')
  renameSync(tmp, path)
}

function clearCredentials(dataDir: string): void {
  const path = join(dataDir, 'credentials.json')
  if (existsSync(path)) renameSync(path, path + '.expired')
}

/**
 * ilink 网关（规格 P0-1 v1.1：官方 ilink bot 协议）。
 * 登录：fetch_qr_code → 轮询 qrcode_status（状态机 wait/scaned/redirect/expired/confirmed）→ 凭证落盘。
 * 收：getUpdates 长轮询（游标 get_updates_buf），图片载荷下载入 inbox。发：sendText（context_token，24h 窗口）。
 */
export function createGateway(config: AppConfig, queue: MessageQueue, dataDir: string): GatewayHandle {
  let stopping = false
  let e9DropCount = 0
  let creds: IlinkCredentials | null = null
  let api: IlinkApi | null = null
  let scheduler: IngestScheduler | null = null
  // 图片批量应答：10 秒窗口内合并为一条「已收到 N 张」（用户反馈防刷屏）
  let imageAckCount = 0
  let imageAckTimer: NodeJS.Timeout | null = null
  // 投递去重（平台会重投同一条消息，CowAgent 同款防御）：msg_id → 首见时间
  const deliveredMsgIds = new Map<string, number>()

  const inboxDir = join(dataDir, 'inbox')
  mkdirSync(inboxDir, { recursive: true })

  const showQr = async (qrUrl: string): Promise<void> => {
    log(`微信二维码链接：${qrUrl}`)
    await QRCode.toFile(join(dataDir, 'qr.png'), qrUrl, { width: 480 })
    log('二维码已刷新：data/qr.png（浏览器打开 data/qr.html 自动跟随）')
  }

  /** 扫码登录状态机（对应 CowAgent _qr_login：480s 超时/10 次刷新/redirect 主机切换）。 */
  async function loginWithQr(): Promise<IlinkCredentials> {
    const anonApi = new IlinkApi(DEFAULT_BASE_URL)
    let qrcode = ''
    let qrContent = ''
    let pollHost = DEFAULT_BASE_URL
    let scannedLogged = false
    let refreshCount = 0
    const deadline = Date.now() + QR_LOGIN_TIMEOUT_S * 1000

    while (Date.now() < deadline) {
      if (!qrcode) {
        const qr = await anonApi.fetchQrCode()
        if (!qr.qrcode) throw new Error('ilink 未返回二维码（get_bot_qrcode 无 qrcode 字段）')
        qrcode = qr.qrcode
        qrContent = qr.qrcode_img_content
        pollHost = DEFAULT_BASE_URL
        scannedLogged = false
        await showQr(qrContent)
      }
      const statusApi = new IlinkApi(pollHost)
      const statusResp = await statusApi.pollQrStatus(qrcode)
      const status = String(statusResp['status'] ?? 'wait')

      if (status === 'wait') continue
      if (status === 'scaned') {
        if (!scannedLogged) {
          log('已扫码，请在手机上确认…')
          scannedLogged = true
        }
        continue
      }
      if (status === 'scaned_but_redirect') {
        const redirectHost = String(statusResp['redirect_host'] ?? '').trim()
        if (redirectHost) {
          pollHost = `https://${redirectHost}`
          log(`扫码状态轮询重定向至 ${redirectHost}`)
        }
        continue
      }
      if (status === 'expired' || status === 'verify_code_blocked') {
        refreshCount += 1
        if (refreshCount >= QR_MAX_REFRESHES) {
          throw new Error(`二维码已刷新 ${QR_MAX_REFRESHES} 次仍未完成登录，请重启重试`)
        }
        log(`二维码已过期，刷新（${refreshCount}/${QR_MAX_REFRESHES}）`)
        qrcode = ''
        continue
      }
      if (status === 'need_verifycode') {
        throw new Error('微信要求输入配对码，当前版本不支持——请稍后重试或换网络环境')
      }
      if (status === 'binded_redirect') {
        throw new Error('该账号已在别处绑定 bot，无法重复授权')
      }
      if (status === 'confirmed') {
        const token = String(statusResp['bot_token'] ?? '')
        const botId = String(statusResp['ilink_bot_id'] ?? '')
        const userId = String(statusResp['ilink_user_id'] ?? '')
        const resultBaseUrl = String(statusResp['baseurl'] ?? DEFAULT_BASE_URL)
        if (!token || !botId) throw new Error('登录已确认但服务端未返回凭证（缺 bot_token/bot_id）')
        log(`✅ 微信登录成功！bot_id=${botId}`)
        return { token, base_url: resultBaseUrl, bot_id: botId, user_id: userId, context_token: '' }
      }
      log(`未知扫码状态：${status}，继续等待`)
    }
    throw new Error(`扫码登录超时（${QR_LOGIN_TIMEOUT_S}s），请重启重试`)
  }

  /** 图片载荷入 inbox（规格 §4 步骤2：消息二进制先落盘，消费侧读 payload_path）。 */
  async function downloadImagePayload(msgId: string, msg: IlinkMessageLike): Promise<string | undefined> {
    const item = msg.item_list?.find((i) => i['type'] === 2)
    const imageItem = item?.['image_item'] as
      | { media?: { encrypt_query_param?: string; aes_key?: string }; aeskey?: string }
      | undefined
    if (!imageItem) return undefined
    const encryptParam = imageItem.media?.encrypt_query_param ?? ''
    const aesKey = imageItem.aeskey ?? imageItem.media?.aes_key ?? ''
    if (!encryptParam || !aesKey) {
      log(`图片载荷缺 CDN 参数（msg=${msgId}）`)
      return undefined
    }
    const savePath = join(inboxDir, `${msgId}.jpg`)
    try {
      await downloadMediaFromCdn(CDN_BASE_URL, encryptParam, aesKey, savePath)
      return savePath
    } catch (err) {
      log(`图片下载失败（msg=${msgId}）：${err instanceof Error ? err.message : String(err)}`)
      return undefined
    }
  }

  async function handleMessage(msg: IlinkMessageLike): Promise<void> {
    const msgId = String(msg.message_id ?? msg.seq ?? '')
    if (deliveredMsgIds.has(msgId)) return // 平台重投递：静默跳过（规格：CowAgent 同款 msg_id 去重）
    if (deliveredMsgIds.size > 500) {
      // 容量护栏：清理半小时前的旧条目
      const cutoff = Date.now() - 30 * 60_000
      for (const [k, t] of deliveredMsgIds) if (t < cutoff) deliveredMsgIds.delete(k)
    }
    deliveredMsgIds.set(msgId, Date.now())

    if (msg.from_user_id !== creds?.user_id) {
      e9DropCount += 1
      log(`E9 drop #${e9DropCount}：非授权账号（零内容记录）`)
      return
    }
    // 跨重启投递去重：该消息在历史运行中已处理过 → 静默
    if (queue.isProcessed(msgId)) return
    if (msg.context_token && creds) {
      creds.context_token = msg.context_token
      saveCredentials(dataDir, creds)
    }
    let textBody = ''
    let hasImage = false
    let imagePayloadPath: string | undefined
    let voiceUnsupported = false
    for (const item of msg.item_list ?? []) {
      const itype = item['type']
      const textItem = item['text_item'] as { text?: string } | undefined
      const voiceItem = item['voice_item'] as { text?: string } | undefined
      if (itype === 1 && typeof textItem?.text === 'string') textBody += textItem.text
      else if (itype === 2) {
        hasImage = true
        imagePayloadPath = await downloadImagePayload(String(msg.message_id ?? msg.seq ?? ''), msg)
      } else if (itype === 3) {
        if (typeof voiceItem?.text === 'string' && voiceItem.text) textBody += voiceItem.text
        else voiceUnsupported = true
      }
    }
    log(`收到消息：from=授权账号 · 含图=${hasImage ? 'Y' : 'N'} · 文本长度=${textBody.trim().length}`)

    const text = textBody.trim()

    // 指令（规格 §4）：仅文本、不入队
    if (!hasImage && text === '帮助') {
      await api?.sendText(msg.from_user_id, buildHelpReply(), msg.context_token)
      return
    }
    if (!hasImage && text === '状态') {
      await api?.sendText(msg.from_user_id, buildStatusReply(queue.stats(), true, scheduler?.statusLine()), msg.context_token)
      return
    }
    if (!hasImage && text === '同步') {
      if (!scheduler) {
        await api?.sendText(msg.from_user_id, '调度器未挂载', msg.context_token)
        return
      }
      const result = await scheduler.ingestNow('手动')
      if (!result.ok && result.summary.includes('运行中')) {
        await api?.sendText(msg.from_user_id, '⏳ 管线正在运行中，请稍后再试', msg.context_token)
      }
      return
    }

    if (hasImage) {
      const msgId = String(msg.message_id ?? msg.seq ?? '')
      queue.append({ msg_id: msgId, type: 'image', payload_path: imagePayloadPath })
      imageAckCount += 1
      if (!imageAckTimer) {
        imageAckTimer = setTimeout(() => {
          imageAckTimer = null
          const n = imageAckCount
          imageAckCount = 0
          if (n > 0 && api && creds) {
            api
              .sendText(creds.user_id, `✅ 已收到 ${n} 张图片 · 处理中（完成后逐张回执）`, creds.context_token)
              .catch((err: unknown) => {
                log(`图片批量应答发送失败：${err instanceof Error ? err.message : String(err)}`)
              })
          }
        }, 10_000)
        imageAckTimer.unref()
      }
      return
    }
    if (text.length > 0) {
      const msgId = String(msg.message_id ?? msg.seq ?? '')
      const payloadPath = join(inboxDir, `${msgId}.txt`)
      writeFileSync(payloadPath, text, 'utf8')
      const isUrl = URL_PATTERN.test(text)
      queue.append({ msg_id: msgId, type: isUrl ? 'url' : 'text', payload_path: payloadPath })
      // 即时应答（用户建议）：入队即确认，最终回执完成后单独送达
      await api
        ?.sendText(
          msg.from_user_id,
          isUrl ? '✅ 链接已收到 · 处理中（完成后回执标题与摘要）' : '✅ 文字已收到 · 处理中（完成后回执）',
          msg.context_token,
        )
        .catch((err: unknown) => {
          log(`即时应答发送失败：${err instanceof Error ? err.message : String(err)}`)
        })
      return
    }
    if (voiceUnsupported) {
      await api?.sendText(msg.from_user_id, '暂不支持该类型', msg.context_token)
    }
  }

  const pollLoop = async (client: IlinkApi): Promise<void> => {
    let buf = ''
    let failures = 0
    while (!stopping) {
      try {
        const resp = await client.getUpdates(buf)
        failures = 0
        if (process.env.WEKB_DEBUG_RAW && (resp.msgs?.length ?? 0) > 0) {
          log(`[DEBUG] getUpdates 原始响应：${JSON.stringify(resp).slice(0, 2000)}`)
        }
        if (resp.ret === -14) {
          log('session 已过期（errcode -14），清除凭证重新扫码')
          clearCredentials(dataDir)
          creds = null
          api = null
          void startImpl()
          return
        }
        const newBuf = resp['get_updates_buf'] as string | undefined
        if (newBuf) buf = newBuf
        for (const msg of resp.msgs ?? []) {
          await handleMessage(msg)
        }
      } catch (err) {
        failures += 1
        const delayS = Math.min(5 * failures, 60)
        log(`getUpdates 失败（连续第 ${failures} 次）：${err instanceof Error ? err.message : String(err)}，${delayS}s 后重试`)
        await new Promise((r) => setTimeout(r, delayS * 1000))
      }
    }
  }

  const startImpl = async (): Promise<void> => {
    creds = loadCredentials(dataDir)
    if (!creds) {
      log('无本地凭证，进入扫码授权流程（用本人主号微信扫码，客户端需 8.0.69+）')
      creds = await loginWithQr()
      saveCredentials(dataDir, creds)
      log(`凭证已保存（bot_id=${creds.bot_id}）· 下次启动免扫码`)
    }
    api = new IlinkApi(creds.base_url || DEFAULT_BASE_URL, creds.token)
    log(`bot 会话就绪（bot_id=${creds.bot_id}）· 长轮询开始`)
    if (creds.context_token) {
      api
        .sendText(creds.user_id, '✅ 鲸吞已上线', creds.context_token)
        .catch((err: unknown) => {
          log(`上线通知发送失败（可能超出 24h 主动消息窗口）：${err instanceof Error ? err.message : String(err)}`)
        })
    }
    void pollLoop(api)
  }

  return {
    start: startImpl,
    stop: () => {
      stopping = true
    },
    isOnline: () => api !== null && !stopping,
    reply: async (text: string) => {
      if (!api || !creds) throw new Error('网关未就绪，无法发送回执')
      await api.sendText(creds.user_id, text, creds.context_token)
    },
    attachScheduler: (s) => {
      scheduler = s
    },
  }
}

const DEFAULT_BASE_URL = 'https://ilinkai.weixin.qq.com'
