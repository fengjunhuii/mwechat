import { describe, expect, it } from 'vitest'
import { isMostlyEnglish, splitChunks } from '../src/translate.js'

describe('isMostlyEnglish（触发判定：英文字符占比 >70% 且字母量 ≥200）', () => {
  it('纯英文长文 → true', () => {
    const en = 'Building effective agents requires simple composable patterns. '.repeat(20)
    expect(isMostlyEnglish(en)).toBe(true)
  })

  it('中文长文 → false', () => {
    const zh = '构建高效智能体需要简单可组合的模式，这是知识库素材的常见形态。'.repeat(20)
    expect(isMostlyEnglish(zh)).toBe(false)
  })

  it('中英混合以中文为主 → false（不触发翻译）', () => {
    const mixed = '这是一段中文为主的素材内容，讲到了 agents、workflows 等概念。'.repeat(10)
    expect(isMostlyEnglish(mixed)).toBe(false)
  })

  it('短英文（低于 200 字母）→ false（太短不值得翻译）', () => {
    expect(isMostlyEnglish('Short note about agents.')).toBe(false)
  })
})

describe('splitChunks（段落边界贪心装块，上限 24）', () => {
  it('多段落按 3000 字符装块', () => {
    const para = 'A'.repeat(800)
    const chunks = splitChunks(Array(10).fill(para).join('\n\n'))
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every((c) => c.length <= 3000 * 2)).toBe(true)
  })

  it('超长单段按句子硬切', () => {
    const giantPara = 'Sentence one here. '.repeat(400) // ~7600 chars 单段
    const chunks = splitChunks(giantPara)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every((c) => c.length <= 3000 * 2)).toBe(true)
  })

  it('短文本单块', () => {
    expect(splitChunks('A'.repeat(500))).toHaveLength(1)
  })
})
