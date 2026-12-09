import { readFileSync } from 'node:fs'
import { chatVision, parseLlmJson, type LlmConfig, LlmError } from '../llm.js'
import { coerceContentType, coerceEntity, type ContentType, type EntityType } from './classify.js'

export interface GithubInfo {
  /** 规范化完整地址（https://github.com/owner/repo） */
  repoUrl: string
  repoName: string
  stars?: string
  language?: string
  summary: string
}

export interface ImageExtractResult {
  ocrText: string
  description: string
  entityType: EntityType
  contentType: ContentType
  topic: string
  category: string
  hasText: boolean
  /** 图片为 GitHub 开源项目介绍时非空（增量写月度合集的依据） */
  github?: GithubInfo
}

const PROMPT = [
  '你是知识库素材助手。分析这张图片：',
  '1) ocr_text：提取图中所有可读文字，逐字保留，没有文字则空串',
  '2) description：一句话视觉内容描述（≤60字）',
  '3) entity_type / content_type / topic：按内容预分类（content_type 判断图片内容本质：视频播放器截图等片段=media；项目/工具介绍界面=tool 或 github-project；教程文档=article；个人笔记=note；无法判断=other）',
  '4) category：领域分类词，从 AI/Agent、前端、后端、工具、数据、多媒体、硬件、学习资源、其他 中选一个',
  '5) github：若图片主体是 GitHub 开源项目的介绍/分享卡片，提取 {"repo_url":"完整地址（从图中文字拼接 owner/repo；确实拼不出完整地址则空串）","repo_name":"owner/repo","stars":"星数原文（如 8,805），没有则空串","language":"语言（如 Rust），没有则空串","summary":"项目一句话介绍（≤80字，从图中文案提炼）"}；非 GitHub 项目则为 null。注意：分享卡片里常常只有 github.com/owner（仓库主页路径）或作者名——能确定 owner 但确定不了 repo 名时，repo_url 留空串并在 summary 里写明「仓库路径不完整」。',
  '输出严格 JSON（无多余文本、无代码围栏）：',
  '{"ocr_text": "...", "description": "...", "entity_type": "concept|tool|person|event|comparison|pattern|overview 之一", "content_type": "github-project|skill|article|news|tool|media|note|other 之一", "topic": "一个主题词", "category": "分类词", "github": null 或 {"repo_url": "...", "repo_name": "...", "stars": "...", "language": "...", "summary": "..."}}',
].join('\n')

/** 规范化 repo 地址：补协议、去尾部标点/路径噪声；无法得到 owner/repo 两段时返回 null。 */
export function normalizeRepoUrl(rawUrl: string, rawName: string): { repoUrl: string; repoName: string } | null {
  let url = rawUrl.trim().replace(/^https?:\/\//i, '').replace(/[),.'"」』\]]+$/u, '').replace(/^@/u, '')
  if (!url) url = rawName.trim()
  url = url.replace(/^github\.com\//i, '')
  const m = url.match(/^([\w.-]+)\/([\w.-]+)/u)
  if (!m) return null
  const repoName = `${m[1]}/${m[2]}`
  return { repoUrl: `https://github.com/${repoName}`, repoName }
}

/** 视觉 LLM：OCR + 内容描述 + 预分类 + GitHub 项目识别（规格 P0-4；ADR 后续：月度合集）。hasText 阈值由调用方按 ocr_min_chars 判定。 */
export async function extractImage(cfg: LlmConfig, imagePath: string): Promise<ImageExtractResult> {
  const b64 = readFileSync(imagePath).toString('base64')
  const ext = imagePath.toLowerCase().endsWith('.png') ? 'png' : 'jpeg'
  const raw = await chatVision(cfg, PROMPT, `data:image/${ext};base64,${b64}`)
  const parsed = parseLlmJson<{
    ocr_text?: string
    description?: string
    entity_type?: string
    content_type?: string
    topic?: string
    category?: string
    github?: { repo_url?: string; repo_name?: string; stars?: string; language?: string; summary?: string } | null
  }>(raw)
  const ocrText = String(parsed.ocr_text ?? '')
  let github: GithubInfo | undefined
  if (parsed.github && typeof parsed.github === 'object') {
    const g = parsed.github
    const norm = normalizeRepoUrl(String(g.repo_url ?? ''), String(g.repo_name ?? ''))
    if (norm) {
      github = {
        repoUrl: norm.repoUrl,
        repoName: norm.repoName,
        stars: String(g.stars ?? '').slice(0, 16) || undefined,
        language: String(g.language ?? '').slice(0, 16) || undefined,
        summary: String(g.summary ?? '').slice(0, 100) || String(parsed.description ?? ''),
      }
    }
  }
  return {
    ocrText,
    description: String(parsed.description ?? '').slice(0, 60),
    entityType: coerceEntity(String(parsed.entity_type ?? '')),
    contentType: coerceContentType(String(parsed.content_type ?? '')),
    topic: String(parsed.topic ?? '图片素材').slice(0, 12),
    category: String(parsed.category ?? '').slice(0, 12),
    hasText: ocrText.length > 0,
    ...(github ? { github } : {}),
  }
}

export { LlmError }
