import { describe, expect, it } from 'vitest'
import { sanitize } from '../src/sanitize.js'

describe('sanitize（规格 §5.3 v1 模式清单）', () => {
  it('api-key 模式：sk- 长串被替换', () => {
    const r = sanitize('我的 key 是 sk-abc123def456ghi789xyz 请勿泄露')
    expect(r.text).toContain('[REDACTED:api-key]')
    expect(r.text).not.toContain('sk-abc123')
    expect(r.hits).toBe(1)
  })

  it('bearer 模式不区分大小写', () => {
    const r = sanitize('Bearer AbcDef12345678901234')
    expect(r.text).toContain('[REDACTED:bearer]')
  })

  it('kv-secret 模式：password=xxx 整段替换', () => {
    const r = sanitize('password: hunter2secret')
    expect(r.text).toContain('[REDACTED:kv-secret]')
    expect(r.text).not.toContain('hunter2')
  })

  it('手机号：11 位且前后非数字', () => {
    const r = sanitize('联系 13812345678 找我')
    expect(r.text).toContain('[REDACTED:mobile]')
  })

  it('普通文本零命中', () => {
    const r = sanitize('这是一篇关于知识管理的文章，讲到了 Zettelkasten 方法。')
    expect(r.hits).toBe(0)
    expect(r.text).toBe('这是一篇关于知识管理的文章，讲到了 Zettelkasten 方法。')
  })

  it('extra 模式可追加（config.sanitize.extra）', () => {
    const r = sanitize('内部编号 ZX-2026-SECRET-42', ['ZX-\\d+-SECRET-\\d+'])
    expect(r.text).toContain('[REDACTED:extra]')
  })
})
