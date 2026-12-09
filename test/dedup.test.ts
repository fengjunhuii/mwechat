import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeUrl, urlHash, SeenUrls } from '../src/dedup.js'

describe('normalizeUrl（MVP v1：trim + 去 fragment，query 全保留）', () => {
  it('去 fragment、trim，query 保留（公众号长链去参会失效）', () => {
    expect(normalizeUrl(' https://mp.weixin.qq.com/s?__biz=MzA==&mid=1&sn=2#wechat_redirect ')).toBe(
      'https://mp.weixin.qq.com/s?__biz=MzA==&mid=1&sn=2',
    )
  })
  it('同 URL 哈希稳定', () => {
    expect(urlHash('https://a.com/x')).toBe(urlHash('https://a.com/x'))
  })
})

describe('SeenUrls.seenWithin（规格 dedup.window_days=30）', () => {
  let dir: string
  let seen: SeenUrls
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wekb-dedup-'))
    seen = new SeenUrls(dir)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('窗口内命中', () => {
    seen.add({ url_hash: 'h1', url: 'https://a.com', first_seen: new Date().toISOString(), raw_path: 'x.md' })
    expect(seen.seenWithin('h1', 30)?.url).toBe('https://a.com')
  })

  it('窗口外（31 天）不命中 → 允许再次收录', () => {
    const old = new Date(Date.now() - 31 * 86_400_000).toISOString()
    seen.add({ url_hash: 'h2', url: 'https://b.com', first_seen: old, raw_path: 'y.md' })
    expect(seen.seenWithin('h2', 30)).toBeNull()
  })

  it('窗口内（29 天）命中', () => {
    const within = new Date(Date.now() - 29 * 86_400_000).toISOString()
    seen.add({ url_hash: 'h3', url: 'https://c.com', first_seen: within, raw_path: 'z.md' })
    expect(seen.seenWithin('h3', 30)?.url).toBe('https://c.com')
  })

  it('无文件时不抛错', () => {
    expect(seen.seenWithin('nope', 30)).toBeNull()
  })

  it('坏行跳过', () => {
    writeFileSync(join(dir, 'seen-urls.jsonl'), '{broken\n', 'utf8')
    expect(seen.seenWithin('h9', 30)).toBeNull()
  })
})
