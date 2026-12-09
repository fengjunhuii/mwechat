import { chatText } from './llm.js'

/**
 * 英文文章翻译（v1.2 增量，用户拍板：只存译文，原文不保留）。
 * 触发：正文英文字符占比 >70% 且字母量 ≥200；长文按段落边界分块顺序译。
 */

const EN_MIN_LETTERS = 200
const CHUNK_SIZE = 3000
const MAX_CHUNKS = 24

export function isMostlyEnglish(text: string): boolean {
  const letters = (text.match(/[A-Za-z]/g) ?? []).length
  const cjk = (text.match(/[一-鿿]/gu) ?? []).length
  if (letters + cjk < EN_MIN_LETTERS) return false
  // 中文字符按 2 倍信息量加权（中文技术文里 sprinkled 英文术语不触发翻译）
  return letters > cjk * 2
}

/** 段落边界贪心装块；单段超长按句子硬切。 */
export function splitChunks(text: string, size = CHUNK_SIZE): string[] {
  const paragraphs = text.split(/\n\n+/)
  const chunks: string[] = []
  let current = ''
  const push = (): void => {
    if (current.trim()) chunks.push(current.trim())
    current = ''
  }
  for (const para of paragraphs) {
    if (para.length > size * 2) {
      push()
      // 超长单段按句子切
      const sentences = para.split(/(?<=[.!?。！？])\s+/u)
      for (const sentence of sentences) {
        if ((current + ' ' + sentence).length > size) push()
        current = current ? `${current} ${sentence}` : sentence
      }
      push()
      continue
    }
    if ((current + '\n\n' + para).length > size) push()
    current = current ? `${current}\n\n${para}` : para
  }
  push()
  return chunks.slice(0, MAX_CHUNKS)
}

/** 译文（顺序分块翻译；chunk 上限 24，超长文章超出部分不译并在文末标注）。 */
export async function translateToChinese(cfg: { baseUrl: string; apiKey: string; textModel: string }, text: string): Promise<string> {
  const chunks = splitChunks(text)
  const out: string[] = []
  for (const [i, chunk] of chunks.entries()) {
    const tailHint = i > 0 ? '\n\n（这是长文翻译的连续段落，直接翻译该段即可，无需重复上下文）' : ''
    const prompt = [
      '将以下英文内容高质量翻译为简体中文。要求：',
      '- 专有名词、产品名、代码、链接保留原文',
      '- 术语准确、语句自然流畅，不逐词直译',
      '- 只输出译文，不要任何解释或前言',
      tailHint,
      `\n${chunk}`,
    ].join('\n')
    const translated = await chatText(
      { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, textModel: cfg.textModel, visionModel: cfg.textModel },
      prompt,
    )
    out.push(translated.trim())
  }
  const joined = out.join('\n\n')
  return chunks.length >= MAX_CHUNKS ? `${joined}\n\n（译文因篇幅限制截断，原文共 ${chunks.length} 块）` : joined
}
