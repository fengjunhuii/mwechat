import { describe, expect, it } from 'vitest'
import { detectPaywall, extractFromHtml } from '../src/extract/url.js'

const FIXTURE_HTML = `<!doctype html><html><head><title>测试文章标题</title></head>
<body><article><h1>测试文章标题</h1><p>${'正文内容。'.repeat(80)}</p></article></body></html>`

describe('extractFromHtml（@mozilla/readability）', () => {
  it('抽取标题与正文', () => {
    const r = extractFromHtml(FIXTURE_HTML, 'https://example.com/post/1')
    expect(r.title).toBe('测试文章标题')
    expect(r.body.length).toBeGreaterThanOrEqual(200)
    expect(r.sourceHost).toBe('example.com')
  })
  it('无 readability 结果时兜底 <title>', () => {
    const r = extractFromHtml('<html><head><title>仅标题</title></head><body></body></html>', 'https://a.com')
    expect(r.title).toBe('仅标题')
  })
})

describe('detectPaywall（规格 E1：正文 <200 字且命中标记，或 401/403）', () => {
  it('短正文 + 付费标记 → paywall', () => {
    expect(detectPaywall('该内容为付费内容，请开通会员后查看', undefined)).toBe(true)
  })
  it('长正文无标记 → 非 paywall', () => {
    expect(detectPaywall('正文'.repeat(200), undefined)).toBe(false)
  })
  it('401/403 直接判 paywall（正文再长也算）', () => {
    expect(detectPaywall('正文'.repeat(300), 401)).toBe(true)
    expect(detectPaywall('正文'.repeat(300), 403)).toBe(true)
  })
  it('短正文但无任何标记且长度 ≥20 → 不判 paywall（走正常入库）', () => {
    expect(detectPaywall('这是一段很短但没有任何特殊标记的正文内容。', undefined)).toBe(false)
  })
})
