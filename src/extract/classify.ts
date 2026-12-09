import { chatText, parseLlmJson, type LlmConfig, LlmError } from '../llm.js'

export const ENTITY_TYPES = ['concept', 'tool', 'person', 'event', 'comparison', 'pattern', 'overview'] as const
export type EntityType = (typeof ENTITY_TYPES)[number]

/** 内容类型八类（用户拍板 2026-12-08）：判定入库素材「是什么」。 */
export const CONTENT_TYPES = [
  'github-project',
  'skill',
  'article',
  'news',
  'tool',
  'media',
  'note',
  'other',
] as const
export type ContentType = (typeof CONTENT_TYPES)[number]

export function coerceEntity(raw: string): EntityType {
  return (ENTITY_TYPES as readonly string[]).includes(raw) ? (raw as EntityType) : 'concept'
}

export function coerceContentType(raw: string): ContentType {
  return (CONTENT_TYPES as readonly string[]).includes(raw) ? (raw as ContentType) : 'other'
}

export interface ClassifyResult {
  summary: string
  entityType: EntityType
  contentType: ContentType
  topic: string
  topics: string[]
  entities: string[]
  keyPoints: string[]
}

const PROMPT_HEADER = [
  '你是知识库素材预分类助手。对给定素材输出严格 JSON（不要任何多余文本、不要代码围栏）：',
  '{',
  '  "content_type": "github-project|skill|article|news|tool|media|note|other 之一（判断素材本质是什么：GitHub 项目页=github-project；Skill/Agent 能力介绍=skill；教程深度文=article；行业资讯快讯=news；工具介绍=tool；视频截图等片段=media；个人速记=note）",',
  '  "summary": "一句话摘要，不超过60字",',
  '  "entity_type": "concept|tool|person|event|comparison|pattern|overview 之一（知识层面的实体类型）",',
  '  "topic": "一个主题词",',
  '  "topics": ["主题标签 1-3 个"],',
  '  "entities": ["关键实体（项目名/产品名/人名/技术栈）最多 5 个，没有则空数组"],',
  '  "key_points": ["关键要点，最多 3 条，每条一句话"]',
  '}',
].join('\n')

function capList(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim().slice(0, 30)).slice(0, max)
}

/** 结构化分析卡（M2.5：内容类型判定 + 实体 + 多标签 + 关键要点；LLM 失败由调用方走 E6）。 */
export async function classifyContent(cfg: LlmConfig, content: string): Promise<ClassifyResult> {
  const clipped = content.slice(0, 12_000)
  const raw = await chatText(cfg, `${PROMPT_HEADER}\n"""\n${clipped}\n"""`)
  const parsed = parseLlmJson<{
    summary?: string
    entity_type?: string
    content_type?: string
    topic?: string
    topics?: string[]
    entities?: string[]
    key_points?: string[]
  }>(raw)
  return {
    summary: (parsed.summary ?? '').slice(0, 60),
    entityType: coerceEntity(String(parsed.entity_type ?? '')),
    contentType: coerceContentType(String(parsed.content_type ?? '')),
    topic: String(parsed.topic ?? '未分类').slice(0, 12),
    topics: capList(parsed.topics, 3),
    entities: capList(parsed.entities, 5),
    keyPoints: capList(parsed.key_points, 3).map((p) => p.slice(0, 80)),
  }
}

export interface TextNoteAnalysis extends ClassifyResult {
  /** 重组后的结构化正文；null = 本质是个人速记，保持原文不重组 */
  reorganizedBody: string | null
}

/**
 * 纯文字素材分析 + 重组（v1.3 用户拍板：GitHub 项目介绍等内容提取重组入库，
 * 不保留原文；本质是个人速记的保持原样）。
 */
export async function analyzeTextNote(cfg: LlmConfig, content: string): Promise<TextNoteAnalysis> {
  const clipped = content.slice(0, 12_000)
  const prompt = [
    '你是知识库素材整理助手。分析这段微信文字素材的本质，输出严格 JSON（无多余文本、无代码围栏）：',
    '{',
    '  "content_type": "github-project|skill|article|news|tool|media|note|other 之一",',
    '  "summary": "一句话摘要 ≤60字",',
    '  "entity_type": "concept|tool|person|event|comparison|pattern|overview 之一",',
    '  "topic": "一个主题词",',
    '  "topics": ["主题标签 1-3 个"],',
    '  "entities": ["关键实体（项目名/产品名/技术栈/链接）最多 5 个"],',
    '  "key_points": ["关键要点 ≤3 条"],',
    '  "reorganized_body": "重组后的结构化 Markdown 正文，或 null"',
    '}',
    '重组规则：',
    '- GitHub 项目介绍/工具介绍/能力介绍 → 重组为结构化卡片：## 是什么（定位一句话）、## 核心能力（列表）、## 技术栈/接入方式、## 链接（原文中出现的地址逐条保留）',
    '- 教程/深度内容 → 按「核心观点 → 展开要点」重组',
    '- 本质是个人随手速记/想法/待办 → reorganized_body 输出 null（保持原文，不重组）',
    '- 重组只调结构和提炼措辞，不编造原文没有的信息',
  ].join('\n')
  const raw = await chatText(cfg, `${prompt}\n"""\n${clipped}\n"""`)
  const parsed = parseLlmJson<{
    summary?: string
    entity_type?: string
    content_type?: string
    topic?: string
    topics?: string[]
    entities?: string[]
    key_points?: string[]
    reorganized_body?: string | null
  }>(raw)
  const reorganized = typeof parsed.reorganized_body === 'string' && parsed.reorganized_body.trim().length > 0
  return {
    summary: (parsed.summary ?? '').slice(0, 60),
    entityType: coerceEntity(String(parsed.entity_type ?? '')),
    contentType: coerceContentType(String(parsed.content_type ?? '')),
    topic: String(parsed.topic ?? '未分类').slice(0, 12),
    topics: capList(parsed.topics, 3),
    entities: capList(parsed.entities, 5),
    keyPoints: capList(parsed.key_points, 3).map((p) => p.slice(0, 80)),
    reorganizedBody: reorganized ? parsed.reorganized_body!.trim() : null,
  }
}

export { LlmError }
