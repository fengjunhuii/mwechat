/** OpenAI 兼容 chat completions 客户端（文本 + 视觉；规格 §4.4，T3=MiniMax 端点）。 */

import type { AppConfig } from './config.js'
import { log } from './logger.js'

export class LlmError extends Error {}

export interface LlmConfig {
  baseUrl: string
  apiKey: string
  textModel: string
  visionModel: string
}

export function makeLlmConfig(config: AppConfig): LlmConfig {
  const apiKey = process.env[config.llm.apiKeyEnv] ?? ''
  if (!config.llm.baseUrl || !apiKey || !config.llm.textModel) {
    throw new LlmError('LLM 配置不完整：需要 config.llm.base_url、环境变量 ' + config.llm.apiKeyEnv + '、text_model')
  }
  return {
    baseUrl: config.llm.baseUrl.replace(/\/+$/u, ''),
    apiKey,
    textModel: config.llm.textModel,
    visionModel: config.llm.visionModel || config.llm.textModel,
  }
}

interface ChatContentPart {
  type: 'text' | 'image_url'
  text?: string
  image_url?: { url: string }
}

// LLM 调用计数（规格 C-4）：内存态、按本地日期归属、跨日重置、进程重启归零（明示不持久化）
const callCounter = { date: '', count: 0 }

// 调用量阈值提醒（ADR-1 台阶3）：muse 免费档日限约 1000 次，超限进入重试/降级
export const LLM_CALL_THRESHOLDS = [300, 600, 850]

function localDateStr(d = new Date()): string {
  return d.toLocaleDateString('sv')
}

function recordLlmCall(): void {
  const today = localDateStr()
  if (callCounter.date !== today) {
    callCounter.date = today
    callCounter.count = 1
  } else {
    callCounter.count += 1
  }
  if (LLM_CALL_THRESHOLDS.includes(callCounter.count)) {
    log(`⚠️ LLM 调用量已达今日 ${callCounter.count} 次——接近免费档日限（约 1000），超限将进入重试/降级；可切回 zhipu/glm-5.4[1m]`)
  }
}

/** 今日（本地日）成功调用次数；上次调用非今日时返回 0。 */
export function getLlmCallsToday(): number {
  if (callCounter.date !== localDateStr()) return 0
  return callCounter.count
}

/** 测试专用：清零计数（不对外暴露）。 */
export function resetLlmCallCounterForTest(): void {
  callCounter.date = ''
  callCounter.count = 0
}

async function chat(cfg: LlmConfig, model: string, content: string | ChatContentPart[], timeoutMs: number): Promise<string> {
  const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content }],
      temperature: 0.3,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!resp.ok) {
    const bodySnippet = (await resp.text().catch(() => '')).slice(0, 200)
    throw new LlmError(`LLM HTTP ${resp.status}: ${bodySnippet}`)
  }
  const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> }
  const contentOut = json.choices?.[0]?.message?.content
  if (typeof contentOut !== 'string') throw new LlmError('LLM 响应缺少 choices[0].message.content')
  recordLlmCall()
  return contentOut
}

/** 文本调用：60 秒超时（规格：外部调用显式传超时）。 */
export function chatText(cfg: LlmConfig, prompt: string): Promise<string> {
  return chat(cfg, cfg.textModel, prompt, 60_000)
}

// ---------- 工具调用通道（ADR-1：agent 循环专用，同一端点 + C-4 计数） ----------

export interface ToolSchema {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

/** agent 循环的消息（wire 形态的收窄版；tool_calls 为已解析的扁平结构）。 */
export interface WireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  tool_calls?: Array<{ id: string; name: string; argsJson: string }>
  tool_call_id?: string
}

export interface LlmTurn {
  content: string
  toolCalls: Array<{ id: string; name: string; argsJson: string }>
  finishReason: string | null
}

/** 工具调用：多轮消息 + 工具表；成功计入 C-4 计数。 */
export async function chatTools(
  cfg: LlmConfig,
  model: string,
  messages: WireMessage[],
  tools: ToolSchema[],
  timeoutMs: number,
): Promise<LlmTurn> {
  const wire = messages.map((m) => {
    const out: Record<string, unknown> = { role: m.role, content: m.content }
    if (m.tool_calls) {
      out.tool_calls = m.tool_calls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: tc.argsJson },
      }))
    }
    if (m.tool_call_id) out.tool_call_id = m.tool_call_id
    return out
  })
  const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({ model, messages: wire, tools, temperature: 0.3 }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!resp.ok) {
    const bodySnippet = (await resp.text().catch(() => '')).slice(0, 200)
    throw new LlmError(`LLM HTTP ${resp.status}: ${bodySnippet}`)
  }
  const json = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string | null; tool_calls?: unknown }; finish_reason?: string }>
  }
  const msg = json.choices?.[0]?.message
  if (!msg || typeof msg !== 'object') throw new LlmError('LLM 响应缺少 choices[0].message')
  const rawCalls = Array.isArray(msg.tool_calls) ? (msg.tool_calls as Array<Record<string, unknown>>) : []
  const toolCalls = rawCalls.map((tc) => {
    const fn = (tc['function'] ?? {}) as Record<string, unknown>
    const args = fn['arguments']
    return {
      id: String(tc['id'] ?? fn['name'] ?? ''),
      name: String(fn['name'] ?? ''),
      argsJson: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
    }
  })
  recordLlmCall()
  return {
    content: typeof msg.content === 'string' ? msg.content : '',
    toolCalls,
    finishReason: json.choices?.[0]?.finish_reason ?? null,
  }
}

/** 视觉调用：文本提示 + 单张图片（base64 data URL），120 秒超时。 */
export function chatVision(cfg: LlmConfig, prompt: string, imageDataUrl: string): Promise<string> {
  return chat(cfg, cfg.visionModel, [
    { type: 'text', text: prompt },
    { type: 'image_url', image_url: { url: imageDataUrl } },
  ], 120_000)
}

/** 解析 LLM 返回的严格 JSON（容忍 ```json 围栏与 JSON 前后的多余文本）。 */
export function parseLlmJson<T>(raw: string): T {
  const stripped = raw.replace(/^```(?:json)?\s*/u, '').replace(/```\s*$/u, '').trim()
  const start = stripped.indexOf('{')
  const end = stripped.lastIndexOf('}')
  if (start === -1 || end === -1) throw new LlmError(`LLM 输出不含 JSON：${raw.slice(0, 100)}`)
  try {
    return JSON.parse(stripped.slice(start, end + 1)) as T
  } catch {
    // 切片含 JSON 外文本（如推理模型输出 {JSON}+说明）：括号平衡提取第一个完整对象重试
    const obj = extractFirstJsonObject(stripped)
    if (!obj) throw new LlmError(`LLM 输出不含合法 JSON：${raw.slice(0, 100)}`)
    return JSON.parse(obj) as T
  }
}

/** 从文本中按括号平衡（感知字符串与转义）提取第一个完整 JSON 对象。 */
function extractFirstJsonObject(s: string): string | null {
  const startIdx = s.indexOf('{')
  if (startIdx === -1) return null
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = startIdx; i < s.length; i++) {
    const ch = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return s.slice(startIdx, i + 1)
    }
  }
  return null
}
