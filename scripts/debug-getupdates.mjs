#!/usr/bin/env node
/**
 * getUpdates 原始响应诊断（90 秒窗口）：配合用户发消息，dump 平台实际推送的内容。
 * 用法：node scripts/debug-getupdates.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const creds = JSON.parse(readFileSync(join(repoRoot, 'data', 'credentials.json'), 'utf8'))

const BASE = creds.base_url || 'https://ilinkai.weixin.qq.com'
const headers = (token) => {
  const h = {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': Buffer.from(String(Math.floor(Math.random() * 0xffffffff))).toString('base64'),
    'iLink-App-Id': 'bot',
    'iLink-App-ClientVersion': '131072',
  }
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

let buf = ''
const deadline = Date.now() + 90_000
let pollN = 0

console.log(`[${new Date().toISOString()}] 诊断开始：请现在往机器人会话发一张图片 + 一条文字（90 秒窗口）`)

while (Date.now() < deadline) {
  pollN += 1
  try {
    const resp = await fetch(`${BASE}/ilink/bot/getupdates`, {
      method: 'POST',
      headers: headers(creds.token),
      body: JSON.stringify({ get_updates_buf: buf, base_info: { channel_version: '2.0.0' } }),
      signal: AbortSignal.timeout(40_000),
    })
    const json = await resp.json()
    const msgs = json.msgs ?? []
    console.log(`[poll #${pollN}] ret=${json.ret} msgs=${msgs.length} buf=${json.get_updates_buf ? 'new' : 'same'}`)
    for (const m of msgs) {
      console.log(`  --- msg ---`)
      console.log(JSON.stringify(m, null, 2).slice(0, 1500))
    }
    if (json.get_updates_buf) buf = json.get_updates_buf
  } catch (err) {
    if (err.name === 'TimeoutError') console.log(`[poll #${pollN}] 长轮询超时（无消息）`)
    else console.log(`[poll #${pollN}] 错误：${err.message}`)
  }
}
console.log('诊断结束')
