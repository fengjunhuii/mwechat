/** agent 主循环（ADR-1 台阶 1）：受限工具循环，红线约束全部内置。
 *
 * 设计参照 mga2trader/ga2/core/loop.py：
 * - NoToolPolicy 结构化三态裁决（finish_reason/存在性检查，绝不正则自然语言）
 * - P62 卡死签名检测（连续相同工具调用 → 纠偏 → 降级）
 * - P69 时间预算（软截止，到点不开新一轮 LLM 调用）
 * - 同轮同签名工具调用去重（防重复落盘）
 * 降级语义（红线 4）：committed=false 的 fallback 表示"agent 没有产生任何持久化副作用"，
 * 调用方（consumer）此时安全地走旧硬编码路由；committed=true 时循环已立即终止，永不 fallback。
 */

import { chatTools, type LlmConfig, type ToolSchema, type WireMessage } from '../llm.js'
import { buildToolSchemas, callSignature, COMMIT_TOOL_NAMES, createToolRunner, type AgentFlows } from './tools.js'

export interface AgentDeps {
  llm: LlmConfig
  flows: AgentFlows
  /** 已脱敏、剔除 URL 后的剩余文本（红线 1：廉价判定在 consumer 先行，这里只见剩余文本） */
  messageText: string
  maxSteps?: number
  deadlineMs?: number
  perCallTimeoutMs?: number
  /** 测试注入；默认真 chatTools（走 C-4 计数） */
  chat?: typeof chatTools
  now?: () => number
}

export type AgentFallbackReason = 'max_steps' | 'deadline' | 'stuck' | 'no_tool_exit' | 'llm_error'

export interface AgentResult {
  /** done=消息已被 agent 处理完毕（无需降级）；fallback=零副作用，调用方走旧路由 */
  status: 'done' | 'fallback'
  reason: 'committed' | 'replied' | 'answered' | 'model_done' | AgentFallbackReason
  steps: number
  committed: boolean
}

const SYSTEM_PROMPT = [
  '你是微信知识库机器人（鲸吞）的消息处理 agent。你收到一条用户消息，先判定意图再通过工具完成处理：',
  '【意图判定】素材入库 = 消息含实质新内容（链接/知识点/笔记/截图素材）；检索查询 = 用户在提问或找东西（如「X是什么」「帮我查」「有没有关于」「怎么用」）。',
  '【入库路径】含链接 → ingest_url（备注文字放 remark）；文字素材/速记 → 先 list_kb_folders 看知识库分类，选最合适的目录 → file_material(folder, title, summary) 直接写入该分类；没有合适分类 → save_note 写入收件箱兜底；',
  '  无知识价值的闲聊/广告/测试 → archive_junk 归档（带标签，绝不丢弃）。默认方向是入库：只有明显无知识价值才归档；判断不了时保守选 save_note。',
  '【查询路径】先 search_materials 检索，必要时 read_material 看命中全文，然后 answer_query 作答。answer_query 规则：≤500 字；只依据检索到的内容回答，检索不到就明说「知识库里没找到相关素材」，严禁编造。回答完成即处理完毕，消息不落库。',
  '【意图判断不了时】纯问句按查询处理；含新知识内容按入库处理（宁存勿丢）。',
  '- commit 工具或 answer_query 成功后立即停止，不要再调用任何工具。',
  '- 禁止：丢弃消息、不用工具直接文字回复、入库场景自由发挥回执（入库回执只能用 send_reply 模板）。',
  '- 不要重复发出完全相同的工具调用——结果不会改变。',
].join('\n')

export async function runAgent(deps: AgentDeps): Promise<AgentResult> {
  const maxSteps = deps.maxSteps ?? 5
  const deadlineMs = deps.deadlineMs ?? 55_000
  const perCallTimeoutMs = deps.perCallTimeoutMs ?? 30_000
  const chat = deps.chat ?? chatTools
  const now = deps.now ?? Date.now
  const t0 = now()
  const runTool = createToolRunner(deps.flows)
  const tools: ToolSchema[] = buildToolSchemas()

  const messages: WireMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: deps.messageText },
  ]

  let committed = false
  let prevSig = ''
  let stuckStreak = 0
  let noToolStreak = 0

  const fallback = (reason: AgentFallbackReason, steps: number): AgentResult => ({ status: 'fallback', reason, steps, committed: false })

  for (let step = 1; step <= maxSteps; step++) {
    // P69 软截止：到点不开新一轮 LLM 调用（committed 时早已 return，此处必为零副作用态）
    if (now() - t0 > deadlineMs) return fallback('deadline', step - 1)

    let turn
    try {
      turn = await chat(deps.llm, deps.llm.textModel, messages, tools, perCallTimeoutMs)
    } catch {
      return fallback('llm_error', step - 1)
    }

    if (turn.toolCalls.length > 0) {
      // 同轮同签名去重（防重复落盘）；跨轮卡死检测（P62）
      const seen = new Map<string, string>()
      const sigs: string[] = []
      const assistantMsg: WireMessage = {
        role: 'assistant',
        content: turn.content,
        tool_calls: turn.toolCalls.map((tc) => ({ id: tc.id, name: tc.name, argsJson: tc.argsJson })),
      }
      messages.push(assistantMsg)
      for (const tc of turn.toolCalls) {
        const sig = callSignature(tc.name, tc.argsJson)
        sigs.push(sig)
        let outcome
        const dup = seen.get(sig)
        if (dup !== undefined) {
          outcome = { status: 'ok' as const, data: dup, deduped: true }
        } else {
          outcome = await runTool(tc.name, tc.argsJson)
          seen.set(sig, outcome.data)
        }
        messages.push({ role: 'tool', content: (outcome.deduped ? '[与本轮先前相同调用结果一致] ' : '') + outcome.data, tool_call_id: tc.id })
        if (outcome.status === 'ok' && COMMIT_TOOL_NAMES.has(tc.name)) {
          try {
            const parsed = JSON.parse(outcome.data) as { status?: string }
            if (parsed.status === 'committed') {
              // 红线 4：commit 成功立即终止——此刻素材已落盘，永不 fallback
              return { status: 'done', reason: 'committed', steps: step, committed: true }
            }
          } catch {
            /* 非 JSON 结果按未提交处理，继续循环 */
          }
        }
        if (outcome.status === 'ok' && tc.name === 'send_reply') {
          try {
            const parsed = JSON.parse(outcome.data) as { status?: string }
            if (parsed.status === 'sent') return { status: 'done', reason: 'replied', steps: step, committed: false }
          } catch {
            /* 继续循环 */
          }
        }
        if (outcome.status === 'ok' && tc.name === 'answer_query') {
          try {
            const parsed = JSON.parse(outcome.data) as { status?: string }
            if (parsed.status === 'answered') return { status: 'done', reason: 'answered', steps: step, committed: false }
          } catch {
            /* 继续循环 */
          }
        }
      }
      // 卡死检测：本轮签名与上一轮完全相同
      const sig = sigs.join('|')
      if (sig === prevSig) {
        stuckStreak += 1
        if (stuckStreak >= 2) return fallback('stuck', step)
        messages.push({ role: 'user', content: '[System] 你连续两轮发出了完全相同的工具调用，结果不会改变。请换一个工具或改变参数，完成一次 commit 后停止。' })
      } else {
        stuckStreak = 0
      }
      prevSig = sig
      noToolStreak = 0
      continue
    }

    // ---- 无工具调用轮：NoToolPolicy 结构化裁决（不看措辞，只看结构信号） ----
    const blank = turn.content.trim() === ''
    if (blank && turn.finishReason === 'length') {
      messages.push({ role: 'user', content: '[System] 上一轮被 token 上限截断。请分小步：本轮只调用一个工具。' })
      continue
    }
    if (blank) {
      noToolStreak += 1
      if (noToolStreak >= 2) return fallback('no_tool_exit', step)
      messages.push({ role: 'user', content: '[System] 上一轮回复为空。请调用一个工具完成处理（ingest_url/save_note/archive_junk）。' })
      continue
    }
    // 有文字但没调工具：模型在用散文回答——纠偏一次，再犯降级
    noToolStreak += 1
    if (noToolStreak >= 2) return fallback('no_tool_exit', step)
    messages.push({ role: 'user', content: '[System] 不要用文字回答。你必须调用工具完成处理：ingest_url / save_note / archive_junk。' })
  }

  return fallback('max_steps', maxSteps)
}
