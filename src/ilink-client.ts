/**
 * 微信官方 ilink bot 协议客户端（Node 移植自 CowAgent channel/weixin/weixin_api.py）
 * 端点：https://ilinkai.weixin.qq.com —— 官方 bot 接口，纯 HTTP。
 * 协议要素：get_bot_qrcode/get_qrcode_status 扫码授权、getUpdates 长轮询、
 * sendMessage 回执（context_token 机制，用户消息后 24h 内可主动发）。
 */

import { randomBytes, randomInt, createDecipheriv } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const DEFAULT_BASE_URL = 'https://ilinkai.weixin.qq.com'
export const CDN_BASE_URL = 'https://novac2c.cdn.weixin.qq.com/c2c'
const CHANNEL_VERSION = '2.0.0'
// iLink-App-ClientVersion: major<<16 | minor<<8 | patch → 2.0.0 = 131072
const CLIENT_VERSION = '131072'
const BOT_TYPE = '3'

export interface IlinkCredentials {
  token: string
  base_url: string
  bot_id: string
  user_id: string
  context_token: string
}

export interface IlinkMessage {
  message_id?: string
  seq?: number
  create_time_ms?: number
  context_token: string
  from_user_id: string
  to_user_id: string
  item_list: Array<Record<string, unknown> & { type: number }>
}

export interface IlinkUpdateResponse {
  ret?: number
  msgs?: IlinkMessage[]
  get_updates_buf?: string
}

function randomUin(): string {
  return Buffer.from(String(randomInt(0, 0xffffffff))).toString('base64')
}

function buildHeaders(token: string = ''): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': randomUin(),
    'iLink-App-Id': 'bot',
    'iLink-App-ClientVersion': CLIENT_VERSION,
  }
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

export class IlinkApi {
  readonly baseUrl: string

  constructor(baseUrl: string = DEFAULT_BASE_URL, private token: string = '') {
    this.baseUrl = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl
  }

  private async post(endpoint: string, body: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    const fullBody = { base_info: { channel_version: CHANNEL_VERSION }, ...body }
    const resp = await fetch(`${this.baseUrl}/${endpoint}`, {
      method: 'POST',
      headers: buildHeaders(this.token),
      body: JSON.stringify(fullBody),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!resp.ok) throw new Error(`ilink ${endpoint} HTTP ${resp.status}`)
    return (await resp.json()) as Record<string, unknown>
  }

  /** 长轮询收消息；超时视为空轮（规格 E8：断网由调用方退避重试）。 */
  async getUpdates(getUpdatesBuf: string, timeoutS = 35): Promise<IlinkUpdateResponse> {
    try {
      const resp = await this.post(
        'ilink/bot/getupdates',
        { get_updates_buf: getUpdatesBuf },
        timeoutS * 1000 + 5000,
      )
      return resp as IlinkUpdateResponse
    } catch (err) {
      if (err instanceof Error && err.name === 'TimeoutError') return { ret: 0, msgs: [] }
      throw err
    }
  }

  /** 回执文本消息（重试 2 次，连接类瞬态错误；发送超时不重试防重发）。 */
  async sendText(to: string, text: string, contextToken: string): Promise<Record<string, unknown>> {
    const body = {
      msg: {
        from_user_id: '',
        to_user_id: to,
        client_id: randomBytes(8).toString('hex'),
        message_type: 2, // BOT
        message_state: 2, // FINISH
        item_list: [{ type: 1, text_item: { text } }],
        context_token: contextToken,
      },
    }
    let lastErr: unknown
    for (let attempt = 0; attempt <= 2; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)))
      try {
        return await this.post('ilink/bot/sendmessage', body, 15_000)
      } catch (err) {
        if (err instanceof Error && err.name === 'TimeoutError') throw err
        lastErr = err
      }
    }
    throw lastErr
  }

  /** 拉取登录二维码（未带 token；qrcode_img_content 为可渲染的二维码链接）。 */
  async fetchQrCode(): Promise<{ qrcode: string; qrcode_img_content: string }> {
    const resp = await fetch(`${this.baseUrl}/ilink/bot/get_bot_qrcode?bot_type=${BOT_TYPE}`, {
      method: 'POST',
      headers: buildHeaders(),
      body: JSON.stringify({ local_token_list: [], base_info: { channel_version: CHANNEL_VERSION } }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!resp.ok) throw new Error(`ilink get_bot_qrcode HTTP ${resp.status}`)
    const json = (await resp.json()) as { qrcode?: string; qrcode_img_content?: string }
    return { qrcode: json.qrcode ?? '', qrcode_img_content: json.qrcode_img_content ?? '' }
  }

  /** 轮询扫码状态；超时视为 wait（协议本身是 35s 长轮询）。 */
  async pollQrStatus(qrcode: string): Promise<Record<string, unknown>> {
    try {
      const resp = await fetch(
        `${this.baseUrl}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`,
        {
          method: 'GET',
          headers: { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': CLIENT_VERSION },
          signal: AbortSignal.timeout(35_000),
        },
      )
      if (!resp.ok) throw new Error(`ilink get_qrcode_status HTTP ${resp.status}`)
      return (await resp.json()) as Record<string, unknown>
    } catch (err) {
      if (err instanceof Error && err.name === 'TimeoutError') return { status: 'wait' }
      throw err
    }
  }
}

/** CDN 下载密钥解析（CowAgent 同款三分支：hex32 → b64-32B-hex → b64-16B）。 */
export function resolveAesKey(aesKey: string): Buffer {
  const asHex = (): Buffer | null => {
    if (!/^[0-9a-fA-F]{32}$/u.test(aesKey)) return null
    const buf = Buffer.from(aesKey, 'hex')
    return buf.length === 16 ? buf : null
  }
  const direct = asHex()
  if (direct) return direct
  const decoded = Buffer.from(aesKey, 'base64')
  if (decoded.length === 32) {
    const inner = Buffer.from(decoded.toString('ascii'), 'hex')
    if (inner.length === 16) return inner
    throw new Error('Invalid AES key: 32 bytes but not valid hex')
  }
  if (decoded.length === 16) return decoded
  throw new Error(`Invalid AES key length after base64 decode: ${decoded.length}`)
}

/** CDN 媒体下载 + AES-128-ECB 解密落盘（协议参考 CowAgent download_media_from_cdn）。 */
export async function downloadMediaFromCdn(
  cdnBaseUrl: string,
  encryptQueryParam: string,
  aesKey: string,
  savePath: string,
  maxBytes = 64 * 1024 * 1024,
): Promise<void> {
  const resp = await fetch(`${cdnBaseUrl}/download?encrypted_query_param=${encodeURIComponent(encryptQueryParam)}`, {
    signal: AbortSignal.timeout(60_000),
  })
  if (!resp.ok) throw new Error(`CDN HTTP ${resp.status}`)
  const buf = Buffer.from(await resp.arrayBuffer())
  if (buf.length > maxBytes) throw new Error(`CDN 载荷超限 ${buf.length}B`)
  const key = resolveAesKey(aesKey)
  const decipher = createDecipheriv('aes-128-ecb', key, null)
  decipher.setAutoPadding(false)
  const decrypted = Buffer.concat([decipher.update(buf), decipher.final()])
  // PKCS7 去填充（0 或 >16 时按未填充处理，与 CowAgent 一致）
  const padLen = decrypted.at(-1) ?? 0
  const plain = padLen === 0 || padLen > 16 ? decrypted : decrypted.subarray(0, decrypted.length - padLen)
  mkdirSync(dirname(savePath), { recursive: true })
  writeFileSync(savePath, plain)
}
