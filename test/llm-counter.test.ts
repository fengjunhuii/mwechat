import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { chatText, getLlmCallsToday, resetLlmCallCounterForTest, type LlmConfig } from '../src/llm.js'

const cfg: LlmConfig = { baseUrl: 'https://mock.local/v1', apiKey: 'k', textModel: 'm', visionModel: 'm' }

function okResponse(content = 'OK'): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
}

beforeEach(() => {
  resetLlmCallCounterForTest()
  vi.useFakeTimers({ now: new Date('2026-12-09T10:00:00') })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('LLM 调用计数（C-4）', () => {
  it('成功调用逐次 +1', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse()))
    await chatText(cfg, 'a')
    await chatText(cfg, 'b')
    expect(getLlmCallsToday()).toBe(2)
  })

  it('失败调用不计入（HTTP 非 2xx / fetch 异常 / 缺 content）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('err', { status: 500 })))
    await expect(chatText(cfg, 'a')).rejects.toThrow()
    expect(getLlmCallsToday()).toBe(0)

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('boom') }))
    await expect(chatText(cfg, 'a')).rejects.toThrow('boom')
    expect(getLlmCallsToday()).toBe(0)

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ nope: 1 }), { status: 200 })))
    await expect(chatText(cfg, 'a')).rejects.toThrow()
    expect(getLlmCallsToday()).toBe(0)
  })

  it('跨日重置（本地日归属）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse()))
    await chatText(cfg, 'a')
    expect(getLlmCallsToday()).toBe(1)
    vi.setSystemTime(new Date('2026-12-10T00:00:01'))
    expect(getLlmCallsToday()).toBe(0)
    await chatText(cfg, 'b')
    expect(getLlmCallsToday()).toBe(1)
  })

  it('vision 调用同样计数', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse()))
    await chatVisionOf(cfg)
    expect(getLlmCallsToday()).toBe(1)
  })
})

async function chatVisionOf(cfg: LlmConfig): Promise<string> {
  const { chatVision } = await import('../src/llm.js')
  return chatVision(cfg, 'describe', 'data:image/png;base64,xxx')
}
