/** agent 工具层（ADR-1）：显式注册表、commit 原子契约、同轮去重、结果截断。
 *
 * 原子性边界：ingest_url / save_note / archive_junk 三个 commit 工具各自的 FlowDeps
 * 实现内部一次性完成「写盘 + seen + 队列 done」，agent 永远看不到分步状态（红线 2）。
 * 宁存勿丢（红线 5）：archive_junk 只归档带标签，不存在丢弃分支。
 */

import type { ToolSchema } from '../llm.js'

export interface FlowResult {
  /** true = 已落盘且队列已标 done（commit 成功）；false = 尝试了但未完成（素材未持久化） */
  ok: boolean
  detail?: string
}

/** 台阶 2 接线时由 consumer 提供实现；台阶 1 测试注入 mock。 */
export interface AgentFlows {
  ingestUrl(url: string, remark: string): Promise<FlowResult>
  saveNote(): Promise<FlowResult>
  archiveJunk(label: string, reason: string): Promise<FlowResult>
  checkSeen(url: string): Promise<{ seen: boolean; firstSeen?: string }>
  sendReply(templateId: string, params: Record<string, string>): Promise<FlowResult>
  /** ADR-2 双向通信：检索/读文/受限自由文本回答 */
  searchMaterials(query: string): Promise<Array<{ name: string; snippet: string }>>
  readMaterial(name: string): Promise<{ name: string; body: string } | null>
  answerQuery(text: string): Promise<FlowResult>
  /** ADR-3 KB 感知入库：知识库地图与分类直写 */
  listKbFolders(): Promise<Array<{ folder: string; purpose: string }>>
  fileMaterial(folder: string, title: string, summary: string): Promise<FlowResult>
}

export const COMMIT_TOOL_NAMES = new Set(['ingest_url', 'save_note', 'archive_junk', 'file_material'])

/** 回执模板枚举（红线 3）：agent 只能点名模板，不能自由文本。 */
export const REPLY_TEMPLATES: Record<string, string> = {
  resend_request: '⚠️ 该消息送达时服务正在升级，内容未能保存。请重发一次',
}

/** URL 参数校验：与 consumer 的 URL_PATTERN 同口径（https?:// 开头）。 */
const URL_RE = /^https?:\/\/\S+$/

export function buildToolSchemas(): ToolSchema[] {
  return [
    {
      type: 'function',
      function: {
        name: 'ingest_url',
        description:
          '收录 URL：抓取正文、摘要、分类、写盘、去重登记、队列完结，一次调用全部完成。链接消息必用此工具。',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '要收录的完整 URL（http/https）' },
            remark: { type: 'string', description: '消息里随链接的备注文字（无则空串）' },
          },
          required: ['url'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'save_note',
        description:
          '把消息文本作为速记素材收录到收件箱（不做分类判断时的兜底入库）：分析、写盘、队列完结，一次调用全部完成。',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_kb_folders',
        description: '列出知识库的顶层分类目录及各自用途（知识库地图）。入库前先调此工具选择最合适的分类目录。',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'file_material',
        description:
          '把消息文本作为素材直接写入知识库的指定分类目录（写入即完成：分析、落盘、队列完结）。folder 必须来自 list_kb_folders 的结果；没有合适分类时用「收件箱」目录。',
        parameters: {
          type: 'object',
          properties: {
            folder: { type: 'string', description: '目标分类目录名（来自 list_kb_folders）' },
            title: { type: 'string', description: '素材标题（≤30 字）' },
            summary: { type: 'string', description: '一句话摘要（≤60 字）' },
          },
          required: ['folder', 'title'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'archive_junk',
        description:
          '归档无知识价值的消息（闲聊/广告/测试）：带标签落盘存档，绝不丢弃。判不了的一律用它兜底。',
        parameters: {
          type: 'object',
          properties: {
            label: { type: 'string', description: '归档标签（如：闲聊/广告/无法判断）' },
            reason: { type: 'string', description: '一句话归档原因' },
          },
          required: ['label'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'check_seen',
        description: '查询某 URL 是否已在近 30 天收录过（只读，不产生副作用）。',
        parameters: {
          type: 'object',
          properties: { url: { type: 'string', description: '要查询的完整 URL' } },
          required: ['url'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'send_reply',
        description:
          '向用户发送回执（仅限模板枚举，不能自由文本）。仅在特殊场景使用（如内容未落盘请用户重发）。',
        parameters: {
          type: 'object',
          properties: {
            template_id: { type: 'string', enum: Object.keys(REPLY_TEMPLATES), description: '回执模板 ID' },
            params: { type: 'object', description: '模板参数（当前模板无需参数）' },
          },
          required: ['template_id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'search_materials',
        description:
          '按关键词检索知识库素材（文件名+正文），返回 top8 命中的文件名与摘要片段。用户提问/查询时先调此工具。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '关键词（可多个，空格分隔）' },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'read_material',
        description: '读取某篇素材的正文内容（配合 search_materials 使用，深入了解命中素材）。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '素材文件名（来自 search_materials 的命中结果）' },
          },
          required: ['name'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'answer_query',
        description:
          '回答用户的查询：组织好的答案文本（≤500 字，只依据检索到的内容，检索不到就明说没找到，严禁编造）。发出后本轮处理即完成。',
        parameters: {
          type: 'object',
          properties: {
            text: { type: 'string', description: '给用户的完整回答（≤500 字）' },
          },
          required: ['text'],
        },
      },
    },
  ]
}

// 工具结果进历史的上限（字符）：路由决策不需要全文，超限 head+tail 截断。
const MAX_TOOL_RESULT_CHARS = 2000

export function truncateToolResult(s: string): string {
  if (s.length <= MAX_TOOL_RESULT_CHARS) return s
  const half = MAX_TOOL_RESULT_CHARS / 2
  return `${s.slice(0, half)}\n...[结果已截断：共 ${s.length} 字符，仅保留首尾]...\n${s.slice(-half)}`
}

export interface ToolOutcome {
  /** ok=工具执行成功（业务成败看 data 里 FlowResult.ok）；error=工具层失败（参数坏/流程抛异常） */
  status: 'ok' | 'error'
  /** 回喂给模型的字符串（已截断） */
  data: string
  /** true 表示该调用与本轮先前调用签名相同、复用结果未重复执行 */
  deduped?: boolean
}

/** 调用签名（loop 用于跨轮卡死检测与同轮去重）：参数规范化后拼接，解析失败用原文。 */
export function callSignature(name: string, argsJson: string): string {
  let norm = argsJson
  try {
    const parsed = JSON.parse(argsJson) as object
    norm = JSON.stringify(parsed, Object.keys(parsed).sort())
  } catch {
    /* 参数不是合法 JSON 时用原文 */
  }
  return `${name}:${norm}`
}

/** 工具执行器：参数校验 → 调 flow → 异常转结构化 error → 截断。永不抛出。 */
export function createToolRunner(flows: AgentFlows) {
  return async function runTool(name: string, argsJson: string): Promise<ToolOutcome> {
    let args: Record<string, unknown>
    try {
      args = JSON.parse(argsJson) as Record<string, unknown>
    } catch {
      return { status: 'error', data: JSON.stringify({ status: 'error', error: `参数不是合法 JSON：${argsJson.slice(0, 80)}` }) }
    }
    try {
      let data: unknown
      if (name === 'ingest_url') {
        const url = String(args['url'] ?? '')
        if (!URL_RE.test(url)) {
          return { status: 'error', data: JSON.stringify({ status: 'error', error: 'url 必须是 http/https 开头的完整链接', got: url.slice(0, 80) }) }
        }
        const r = await flows.ingestUrl(url, String(args['remark'] ?? ''))
        data = { status: r.ok ? 'committed' : 'failed', detail: r.detail ?? '' }
      } else if (name === 'save_note') {
        const r = await flows.saveNote()
        data = { status: r.ok ? 'committed' : 'failed', detail: r.detail ?? '' }
      } else if (name === 'list_kb_folders') {
        const folders = await flows.listKbFolders()
        data = { status: 'ok', folders }
      } else if (name === 'file_material') {
        const folder = String(args['folder'] ?? '').trim()
        const title = String(args['title'] ?? '').trim()
        if (!folder || !title) {
          return { status: 'error', data: JSON.stringify({ status: 'error', error: 'folder 与 title 不能为空' }) }
        }
        const r = await flows.fileMaterial(folder, title, String(args['summary'] ?? ''))
        data = { status: r.ok ? 'committed' : 'failed', detail: r.detail ?? '' }
      } else if (name === 'archive_junk') {
        const label = String(args['label'] ?? '').trim()
        if (!label) {
          return { status: 'error', data: JSON.stringify({ status: 'error', error: 'label 不能为空' }) }
        }
        const r = await flows.archiveJunk(label, String(args['reason'] ?? ''))
        data = { status: r.ok ? 'committed' : 'failed', detail: r.detail ?? '' }
      } else if (name === 'check_seen') {
        const url = String(args['url'] ?? '')
        if (!URL_RE.test(url)) {
          return { status: 'error', data: JSON.stringify({ status: 'error', error: 'url 必须是 http/https 开头的完整链接', got: url.slice(0, 80) }) }
        }
        const r = await flows.checkSeen(url)
        data = r
      } else if (name === 'send_reply') {
        const tid = String(args['template_id'] ?? '')
        const tpl = REPLY_TEMPLATES[tid]
        if (!tpl) {
          return { status: 'error', data: JSON.stringify({ status: 'error', error: `未知回执模板：${tid}，可用：${Object.keys(REPLY_TEMPLATES).join('/')}` }) }
        }
        const r = await flows.sendReply(tid, (args['params'] ?? {}) as Record<string, string>)
        data = { status: r.ok ? 'sent' : 'failed', template: tid, detail: r.detail ?? '' }
      } else if (name === 'search_materials') {
        const q = String(args['query'] ?? '').trim()
        if (!q) {
          return { status: 'error', data: JSON.stringify({ status: 'error', error: 'query 不能为空' }) }
        }
        const hits = await flows.searchMaterials(q)
        data = { status: 'ok', count: hits.length, hits }
      } else if (name === 'read_material') {
        const matName = String(args['name'] ?? '').trim()
        if (!matName) {
          return { status: 'error', data: JSON.stringify({ status: 'error', error: 'name 不能为空' }) }
        }
        const mat = await flows.readMaterial(matName)
        if (!mat) {
          return { status: 'error', data: JSON.stringify({ status: 'error', error: `素材不存在或名称非法：${matName}` }) }
        }
        data = { status: 'ok', name: mat.name, body: mat.body }
      } else if (name === 'answer_query') {
        let text = String(args['text'] ?? '').trim()
        if (!text) {
          return { status: 'error', data: JSON.stringify({ status: 'error', error: 'text 不能为空' }) }
        }
        let truncated = false
        if (text.length > 500) {
          text = text.slice(0, 500)
          truncated = true
        }
        const r = await flows.answerQuery(text)
        data = { status: r.ok ? 'answered' : 'failed', truncated, detail: r.detail ?? '' }
      } else {
        return { status: 'error', data: JSON.stringify({ status: 'error', error: `未知工具：${name}，可用：ingest_url/save_note/archive_junk/check_seen/send_reply/search_materials/read_material/answer_query` }) }
      }
      return { status: 'ok', data: truncateToolResult(JSON.stringify(data)) }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { status: 'error', data: truncateToolResult(JSON.stringify({ status: 'error', error: msg })) }
    }
  }
}
