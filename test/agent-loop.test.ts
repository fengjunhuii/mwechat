import { describe, expect, it, beforeEach, vi } from 'vitest'
import { runAgent, type AgentDeps, type AgentResult } from '../src/agent/loop.js'
import type { AgentFlows } from '../src/agent/tools.js'
import { chatTools, getLlmCallsToday, resetLlmCallCounterForTest, type LlmConfig, type LlmTurn, type WireMessage } from '../src/llm.js'

const cfg: LlmConfig = { baseUrl: 'https://mock.local/v1', apiKey: 'k', textModel: 'm', visionModel: 'm' }

function makeFlows(overrides: Partial<AgentFlows> = {}): AgentFlows & { ingestUrl: ReturnType<typeof vi.fn>; saveNote: ReturnType<typeof vi.fn>; archiveJunk: ReturnType<typeof vi.fn>; checkSeen: ReturnType<typeof vi.fn>; sendReply: ReturnType<typeof vi.fn>; searchMaterials: ReturnType<typeof vi.fn>; readMaterial: ReturnType<typeof vi.fn>; answerQuery: ReturnType<typeof vi.fn>; listKbFolders: ReturnType<typeof vi.fn>; fileMaterial: ReturnType<typeof vi.fn> } {
  const ingestUrl = vi.fn(async () => ({ ok: true as const, detail: '已收录：测试文章' }))
  const saveNote = vi.fn(async () => ({ ok: true as const, detail: '已收录速记' }))
  const archiveJunk = vi.fn(async () => ({ ok: true as const, detail: '已归档' }))
  const checkSeen = vi.fn(async () => ({ seen: false as const }))
  const sendReply = vi.fn(async () => ({ ok: true as const, detail: '已发送' }))
  const searchMaterials = vi.fn(async () => [{ name: 'a.md', snippet: '…命中片段…' }])
  const readMaterial = vi.fn(async () => ({ name: 'a.md', body: '素材正文' }))
  const answerQuery = vi.fn(async () => ({ ok: true as const, detail: '已回答' }))
  const listKbFolders = vi.fn(async () => [{ folder: 'wiki', purpose: '知识正文' }, { folder: '收件箱', purpose: '兜底' }])
  const fileMaterial = vi.fn(async () => ({ ok: true as const, detail: '已写入 wiki/' }))
  return { ingestUrl, saveNote, archiveJunk, checkSeen, sendReply, searchMaterials, readMaterial, answerQuery, listKbFolders, fileMaterial, ...overrides }
}

function turn(content = '', toolCalls: LlmTurn['toolCalls'] = [], finishReason: string | null = 'stop'): LlmTurn {
  return { content, toolCalls, finishReason }
}

function toolCall(name: string, args: Record<string, unknown>, id = 'c1'): LlmTurn['toolCalls'][number] {
  return { id, name, argsJson: JSON.stringify(args) }
}

/** 按调用次序回放 LLM 轮次；超出脚本后抛错（防止测试里循环失控）。 */
function scriptChat(script: LlmTurn[]): { chat: AgentDeps['chat']; calls: WireMessage[][] } {
  const calls: WireMessage[][] = []
  const chat = vi.fn(async (_cfg: LlmConfig, _m: string, messages: WireMessage[]): Promise<LlmTurn> => {
    calls.push(messages)
    const t = script[calls.length - 1]
    if (!t) throw new Error(`脚本耗尽（第 ${calls.length} 次调用）`)
    return t
  })
  return { chat: chat as unknown as AgentDeps['chat'], calls }
}

function makeDeps(script: LlmTurn[], flows: AgentFlows, overrides: Partial<AgentDeps> = {}): AgentDeps {
  const { chat } = scriptChat(script)
  return { llm: cfg, flows, messageText: '测试消息', chat, ...overrides }
}

beforeEach(() => {
  resetLlmCallCounterForTest()
})

describe('agent 循环 · 终止语义三态（验证门 2）', () => {
  it('纯 tool_calls：commit 成功 → done(committed)，且不再发起后续 LLM 调用', async () => {
    const flows = makeFlows()
    const deps = makeDeps([turn('', [toolCall('ingest_url', { url: 'https://a.com/1' })])], flows)
    const r = await runAgent(deps)
    expect(r).toEqual({ status: 'done', reason: 'committed', steps: 1, committed: true })
    expect(flows.ingestUrl).toHaveBeenCalledTimes(1)
  })

  it('content 与 tool_calls 同发：工具照常执行，正文不干扰 commit', async () => {
    const flows = makeFlows()
    const deps = makeDeps([turn('好的，我来收录。', [toolCall('ingest_url', { url: 'https://a.com/2' }, 'c2')])], flows)
    const r = await runAgent(deps)
    expect(r.status).toBe('done')
    expect(r.committed).toBe(true)
    expect(flows.ingestUrl).toHaveBeenCalledTimes(1)
  })

  it('纯散文（无工具）：纠偏一次后 commit → done；纠偏提示进历史', async () => {
    const flows = makeFlows()
    const deps = makeDeps([
      turn('这条消息看起来是一条广告。'),
      turn('', [toolCall('archive_junk', { label: '广告' }, 'c3')]),
    ], flows)
    const r = await runAgent(deps)
    expect(r).toEqual({ status: 'done', reason: 'committed', steps: 2, committed: true })
    expect(flows.archiveJunk).toHaveBeenCalledWith('广告', '')
    const calls = (deps.chat as ReturnType<typeof vi.fn>).mock.calls as Array<[unknown, unknown, WireMessage[], unknown, unknown]>
    const secondCallMessages = calls[1][2]
    expect(secondCallMessages.some((m) => m.role === 'user' && m.content.includes('[System] 不要用文字回答'))).toBe(true)
  })

  it('散文连续两次（纠偏无效）→ fallback(no_tool_exit) 零副作用', async () => {
    const flows = makeFlows()
    const deps = makeDeps([turn('我觉得这条不错。'), turn('真的，这条很有意思。')], flows)
    const r = await runAgent(deps)
    expect(r).toMatchObject({ status: 'fallback', reason: 'no_tool_exit', committed: false })
    expect(flows.ingestUrl).not.toHaveBeenCalled()
    expect(flows.saveNote).not.toHaveBeenCalled()
    expect(flows.archiveJunk).not.toHaveBeenCalled()
  })
})

describe('agent 循环 · 原子 commit 与去重', () => {
  it('同轮两条完全相同的 ingest_url 只执行一次（同签名去重）', async () => {
    const flows = makeFlows()
    const deps = makeDeps([turn('', [
      toolCall('ingest_url', { url: 'https://a.com/dup' }, 'd1'),
      toolCall('ingest_url', { url: 'https://a.com/dup' }, 'd2'),
    ])], flows)
    const r = await runAgent(deps)
    expect(r.status).toBe('done')
    expect(flows.ingestUrl).toHaveBeenCalledTimes(1)
    const calls = (deps.chat as ReturnType<typeof vi.fn>).mock.calls as Array<[unknown, unknown, WireMessage[], unknown, unknown]>
    void calls
  })

  it('commit 工具返回 ok:false（failed）不终止，模型可改道 archive_junk', async () => {
    const flows = makeFlows({ ingestUrl: vi.fn(async () => ({ ok: false as const, detail: '抓取失败' })) })
    const deps = makeDeps([
      turn('', [toolCall('ingest_url', { url: 'https://a.com/x' }, 'f1')]),
      turn('', [toolCall('archive_junk', { label: '抓取失败' }, 'f2')]),
    ], flows)
    const r = await runAgent(deps)
    expect(r).toEqual({ status: 'done', reason: 'committed', steps: 2, committed: true })
    expect(flows.archiveJunk).toHaveBeenCalledTimes(1)
  })
})

describe('agent 循环 · 护栏降级（红线 4/7，零副作用）', () => {
  it('连续三轮相同签名 → fallback(stuck)', async () => {
    const flows = makeFlows()
    const deps = makeDeps([
      turn('', [toolCall('check_seen', { url: 'https://a.com/s' }, 's1')]),
      turn('', [toolCall('check_seen', { url: 'https://a.com/s' }, 's2')]),
      turn('', [toolCall('check_seen', { url: 'https://a.com/s' }, 's3')]),
    ], flows)
    const r = await runAgent(deps)
    expect(r).toMatchObject({ status: 'fallback', reason: 'stuck', committed: false })
    expect(flows.archiveJunk).not.toHaveBeenCalled()
  })

  it('步数跑满（参数每轮不同）→ fallback(max_steps)', async () => {
    const flows = makeFlows()
    const script = Array.from({ length: 5 }, (_, i) => turn('', [toolCall('check_seen', { url: `https://a.com/${i}` }, `m${i}`)]))
    const r = await runAgent(makeDeps(script, flows))
    expect(r).toMatchObject({ status: 'fallback', reason: 'max_steps', steps: 5, committed: false })
  })

  it('deadline 已过 → 不发起任何 LLM 调用，直接 fallback(deadline)', async () => {
    const flows = makeFlows()
    const { chat } = scriptChat([])
    let tick = 0
    const r = await runAgent({ llm: cfg, flows, messageText: 'x', chat, now: () => ++tick * 60_000 })
    expect(r).toMatchObject({ status: 'fallback', reason: 'deadline', steps: 0 })
    expect(chat).not.toHaveBeenCalled()
  })

  it('LLM 调用抛错 → fallback(llm_error) 零副作用', async () => {
    const flows = makeFlows()
    const chat = vi.fn(async () => { throw new Error('boom') }) as unknown as AgentDeps['chat']
    const r = await runAgent({ llm: cfg, flows, messageText: 'x', chat })
    expect(r).toMatchObject({ status: 'fallback', reason: 'llm_error', committed: false })
  })
})

describe('agent 循环 · 工具层契约', () => {
  it('坏参数 → 结构化 error 回喂，模型自纠后 commit 成功', async () => {
    const flows = makeFlows()
    const deps = makeDeps([
      turn('', [toolCall('ingest_url', { url: '不是链接' }, 'b1')]),
      turn('', [toolCall('ingest_url', { url: 'https://a.com/ok' }, 'b2')]),
    ], flows)
    const r = await runAgent(deps)
    expect(r.status).toBe('done')
    expect(flows.ingestUrl).toHaveBeenCalledTimes(1)
    const calls = (deps.chat as ReturnType<typeof vi.fn>).mock.calls as Array<[unknown, unknown, WireMessage[], unknown, unknown]>
    const secondCallMessages = calls[1][2]
    expect(secondCallMessages.some((m) => m.role === 'tool' && m.content.includes('error'))).toBe(true)
  })

  it('send_reply 未知模板 → error；已知模板 → done(replied)', async () => {
    const flows = makeFlows()
    const deps = makeDeps([turn('', [toolCall('send_reply', { template_id: 'freestyle' }, 'r1')])], flows)
    const mid = await runAgent(deps)
    expect(mid.status).toBe('fallback')

    const flows2 = makeFlows()
    const deps2 = makeDeps([turn('', [toolCall('send_reply', { template_id: 'resend_request' }, 'r2')])], flows2)
    const r = await runAgent(deps2)
    expect(r).toEqual({ status: 'done', reason: 'replied', steps: 1, committed: false })
    expect(flows2.sendReply).toHaveBeenCalledWith('resend_request', {})
  })

  it('流程抛异常 → 工具层转结构化 error，不炸循环', async () => {
    const flows = makeFlows({ ingestUrl: vi.fn(async () => { throw new Error('网络断开') }) })
    const deps = makeDeps([
      turn('', [toolCall('ingest_url', { url: 'https://a.com/e' }, 'e1')]),
      turn('', [toolCall('archive_junk', { label: '网络异常' }, 'e2')]),
    ], flows)
    const r = await runAgent(deps)
    expect(r.status).toBe('done')
    expect(flows.archiveJunk).toHaveBeenCalledTimes(1)
  })

  it('超长工具结果进历史前被 head+tail 截断', async () => {
    const long = 'x'.repeat(5000)
    const flows = makeFlows({ saveNote: vi.fn(async () => ({ ok: false as const, detail: long })) })
    const deps = makeDeps([
      turn('', [toolCall('save_note', {}, 't1')]),
      turn('', [toolCall('archive_junk', { label: '兜底' }, 't2')]),
    ], flows)
    const r = await runAgent(deps)
    expect(r.status).toBe('done')
    const calls = (deps.chat as ReturnType<typeof vi.fn>).mock.calls as Array<[unknown, unknown, WireMessage[], unknown, unknown]>
    const secondCallMessages = calls[1][2]
    const toolMsg = secondCallMessages.find((m) => m.role === 'tool')
    expect(toolMsg).toBeDefined()
    expect(toolMsg && toolMsg.content.length < 2600).toBe(true)
    expect(toolMsg?.content).toContain('已截断')
  })
})

describe('agent 循环 · 查询路径（ADR-2 双向通信）', () => {
  it('查询意图：search → answer_query → done(answered)，消息不落库', async () => {
    const flows = makeFlows()
    const deps = makeDeps([
      turn('', [toolCall('search_materials', { query: 'agent 路由' }, 'q1')]),
      turn('', [toolCall('read_material', { name: 'a.md' }, 'q2')]),
      turn('', [toolCall('answer_query', { text: '知识库里有 2 篇相关素材：…' }, 'q3')]),
    ], flows)
    const r = await runAgent(deps)
    expect(r).toEqual({ status: 'done', reason: 'answered', steps: 3, committed: false })
    expect(flows.searchMaterials).toHaveBeenCalledWith('agent 路由')
    expect(flows.readMaterial).toHaveBeenCalledWith('a.md')
    expect(flows.answerQuery).toHaveBeenCalledTimes(1)
    expect(flows.ingestUrl).not.toHaveBeenCalled()
  })

  it('answer_query 超长截断：>500 字截到 500（验证门）', async () => {
    const flows = makeFlows()
    const long = '答'.repeat(700)
    const deps = makeDeps([turn('', [toolCall('answer_query', { text: long }, 'q4')])], flows)
    const r = await runAgent(deps)
    expect(r).toEqual({ status: 'done', reason: 'answered', steps: 1, committed: false })
    const passed = flows.answerQuery.mock.calls[0][0] as string
    expect(passed.length).toBe(500)
  })

  it('answer_query 空文本 → error 回喂，模型改道 commit 成功（宁存勿丢）', async () => {
    const flows = makeFlows()
    const deps = makeDeps([
      turn('', [toolCall('answer_query', { text: '  ' }, 'q5')]),
      turn('', [toolCall('save_note', {}, 'q6')]),
    ], flows)
    const r = await runAgent(deps)
    expect(r).toEqual({ status: 'done', reason: 'committed', steps: 2, committed: true })
    expect(flows.answerQuery).not.toHaveBeenCalled()
  })

  it('read_material 路径穿越名称 → error 回喂', async () => {
    const flows = makeFlows({ readMaterial: vi.fn(async () => null) })
    const deps = makeDeps([
      turn('', [toolCall('read_material', { name: '../config.yaml' }, 'q7')]),
      turn('', [toolCall('answer_query', { text: '没找到' }, 'q8')]),
    ], flows)
    const r = await runAgent(deps)
    expect(r.status).toBe('done')
    const calls = (deps.chat as ReturnType<typeof vi.fn>).mock.calls as Array<[unknown, unknown, WireMessage[], unknown, unknown]>
    const toolMsg = calls[1][2].find((m) => m.role === 'tool')
    expect(toolMsg?.content).toContain('素材不存在或名称非法')
  })
})
describe('agent 循环 · C-4 计数集成（真 chatTools）', () => {
  it('经真 chatTools 的每步 LLM 调用计入 llm_calls_today', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'ingest_url', arguments: '{"url":"https://a.com/c4"}' } }] }, finish_reason: 'tool_calls' }],
    }), { status: 200 })))
    const flows = makeFlows()
    const r: AgentResult = await runAgent({ llm: cfg, flows, messageText: 'x' })
    expect(r.status).toBe('done')
    expect(getLlmCallsToday()).toBe(1)
    vi.unstubAllGlobals()
  })

  it('调用量跨越阈值时打警告日志（台阶 3 监控）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 })))
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { chatText: chat } = await import('../src/llm.js')
    for (let i = 0; i < 300; i++) await chat(cfg, 'x')
    const warnLines = spy.mock.calls.map((c) => String(c[0])).filter((s) => s.includes('LLM 调用量'))
    expect(warnLines).toHaveLength(1)
    expect(warnLines[0]).toContain('300')
    spy.mockRestore()
    vi.unstubAllGlobals()
  })
})
