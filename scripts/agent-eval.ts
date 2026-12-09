/** ADR-1 验证门 1：agent 路由离线评测。
 *
 * 取 data/pending.jsonl 最近 20 条 text 类消息（gateway 入队时已排除 URL 文本，
 * 即 agent 真实接管面），跑真 LLM + mock flows（只记录路由决策，零副作用）。
 * 通过线：有效决策率 ≥95%（done / 总数），fallback 全部列出归因；
 * archive_junk 决策逐条列出供人工复核（归档是唯一高风险方向）。
 * 运行：npx tsx scripts/agent-eval.ts；退出码 0=过门 / 1=未过。
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../src/config.js'
import { loadDotEnv } from '../src/env.js'
import { makeLlmConfig } from '../src/llm.js'
import { runAgent, type AgentResult } from '../src/agent/loop.js'
import type { AgentFlows, FlowResult } from '../src/agent/tools.js'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

interface PendingLine {
  msg_id: string
  type: string
  state: string
  payload_path?: string
  created_at: string
}

const SAMPLE = 20

async function main(): Promise<void> {
  loadDotEnv(repoRoot)
  const config = loadConfig(repoRoot)
  const llm = makeLlmConfig(config)
  console.log(`模型：${llm.textModel} @ ${llm.baseUrl}`)

  const lines = readFileSync(join(repoRoot, 'data', 'pending.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as PendingLine)
    .filter((r) => r.type === 'text' && r.payload_path && existsSync(r.payload_path))

  // 语料 = pending 里的 text 消息（agent 真实接管面）；不足 SAMPLE 时用知识库历史素材正文补足
  // （_raw/wechat 的素材本身就是当年的消息文本，是最接近真实分布的可用语料）
  type Corpus = { source: string; text: string }
  const corpus: Corpus[] = lines.slice(-SAMPLE).map((r) => ({
    source: 'pending',
    text: readFileSync(r.payload_path as string, 'utf8'),
  }))
  if (corpus.length < SAMPLE) {
    const matsDir = join(config.mobsidianRoot, '_raw', 'wechat')
    if (existsSync(matsDir)) {
      const mats = readdirSync(matsDir)
        .filter((f) => f.endsWith('.md'))
        .map((f) => ({ f, m: statSync(join(matsDir, f)).mtimeMs }))
        .sort((a, b) => b.m - a.m)
      for (const { f } of mats) {
        if (corpus.length >= SAMPLE) break
        const raw = readFileSync(join(matsDir, f), 'utf8')
        const fmEnd = raw.indexOf('---', 3)
        const body = fmEnd === -1 ? raw : raw.slice(raw.indexOf('\n', fmEnd) + 1)
        const text = body.replace(/## 元数据[\s\S]*$/u, '').trim()
        if (text.length < 10) continue
        corpus.push({ source: `material:${f.slice(0, 24)}`, text })
      }
    }
  }

  console.log(`语料：pending text 消息 ${lines.length} 条 + 知识库历史素材补足 = ${corpus.length} 条\n`)

  const results: Array<{ preview: string; route: string; r: AgentResult }> = []
  let llmErrorCount = 0

  for (const [i, item] of corpus.entries()) {
    const text = item.text
    if (!text.trim()) {
      console.log(`${i + 1}. [空载荷] 跳过`)
      continue
    }
    const routes: string[] = []
    const flows: AgentFlows = {
      ingestUrl: async (): Promise<FlowResult> => { routes.push('ingest_url'); return { ok: true, detail: '评测：已收录' } },
      saveNote: async (): Promise<FlowResult> => { routes.push('save_note'); return { ok: true, detail: '评测：已收录' } },
      archiveJunk: async (label): Promise<FlowResult> => { routes.push(`archive_junk(${label})`); return { ok: true, detail: '评测：已归档' } },
      checkSeen: async () => ({ seen: false }),
      sendReply: async (tid): Promise<FlowResult> => { routes.push(`send_reply(${tid})`); return { ok: true, detail: '评测：已回执' } },
    }
    const r = await runAgent({ llm, flows, messageText: text.slice(0, 8000), deadlineMs: 50_000 })
    const route = routes[0] ?? `无(${r.reason})`
    if (r.status === 'fallback' && r.reason === 'llm_error') llmErrorCount += 1
    results.push({ preview: text.replace(/\s+/g, ' ').slice(0, 38), route, r })
    console.log(`${i + 1}. [${route}] ${r.status}/${r.reason} ${r.steps}步 ｜ ${item.source} ｜ ${text.replace(/\s+/g, ' ').slice(0, 38)}`)
  }

  const done = results.filter((x) => x.r.status === 'done').length
  const fallbacks = results.filter((x) => x.r.status === 'fallback')
  const junk = results.filter((x) => x.route.startsWith('archive_junk'))
  const valid = done / Math.max(results.length, 1)
  console.log('\n========== 评测汇总 ==========')
  console.log(`有效决策率：${done}/${results.length} = ${(valid * 100).toFixed(0)}%（门：≥95%）`)
  console.log(`路由分布：save_note=${results.filter((x) => x.route === 'save_note').length}  archive_junk=${junk.length}  其他=${results.length - results.filter((x) => x.route === 'save_note').length - junk.length}`)
  console.log(`LLM 错误：${llmErrorCount}`)
  if (fallbacks.length > 0) {
    console.log('fallback 明细：')
    fallbacks.forEach((f) => console.log(`  - ${f.r.reason} ｜ ${f.preview}`))
  }
  if (junk.length > 0) {
    console.log('归档决策（人工复核区——归档是唯一高风险方向）：')
    junk.forEach((f) => console.log(`  - ${f.route} ｜ ${f.preview}`))
  }
  const pass = valid >= 0.95
  console.log(`\n验证门 1：${pass ? '✅ PASS' : '❌ FAIL'}`)
  process.exitCode = pass ? 0 : 1
}

void main().catch((err) => {
  console.error('评测脚本异常：', err)
  process.exitCode = 1
})
