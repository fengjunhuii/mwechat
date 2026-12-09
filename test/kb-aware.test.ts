import { describe, expect, it, beforeEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HashIndex, contentHash } from '../src/dedup.js'
import { scanKbDirs, loadKbMapCache, saveKbMapCache, ensureKbMap } from '../src/kb-map.js'
import { appendGithubMonthly, writeMaterialToDir } from '../src/disk-writer.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wekb-kb-'))
})

describe('HashIndex 内容哈希去重', () => {
  it('登记后窗口内命中；窗口外不命中', () => {
    const idx = new HashIndex(dir)
    const h = contentHash('hello')
    expect(idx.seenWithin(h, 30)).toBeNull()
    idx.add({ hash: h, kind: 'text', first_seen: new Date().toISOString() })
    expect(idx.seenWithin(h, 30)?.kind).toBe('text')
    // 窗口外（31 天前）
    const old = new Date(Date.now() - 31 * 86_400_000).toISOString()
    idx.add({ hash: contentHash('old'), kind: 'image', first_seen: old })
    expect(idx.seenWithin(contentHash('old'), 30)).toBeNull()
  })
})

describe('KB 地图（scanKbDirs + 缓存 + LLM 生成）', () => {
  function makeKb(): string {
    const root = mkdtempSync(join(tmpdir(), 'wekb-root-'))
    for (const d of ['wiki', 'human', '_raw', 'assets', '.obsidian', 'scripts']) mkdirSync(join(root, d), { recursive: true })
    writeFileSync(join(root, 'wiki', 'a.md'), '# x')
    writeFileSync(join(root, 'human', 'b.md'), '# y')
    return root
  }

  it('scanKbDirs：排除系统目录，只留内容目录', () => {
    expect(scanKbDirs(makeKb())).toEqual(['human', 'wiki'])
  })

  it('缓存命中：目录集未变时不重新生成（不调 LLM）', async () => {
    const root = makeKb()
    const dataDir = mkdtempSync(join(tmpdir(), 'wekb-data-'))
    saveKbMapCache(dataDir, { generatedAt: 't0', dirSet: ['human', 'wiki'], folders: [{ folder: 'wiki', purpose: '知识正文' }] })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('不应发起 LLM 调用'))
    const map = await ensureKbMap(root, dataDir, { baseUrl: 'https://x/v1', apiKey: 'k', textModel: 'm', visionModel: 'm' })
    expect(map.folders).toEqual([{ folder: 'wiki', purpose: '知识正文' }])
    fetchSpy.mockRestore()
  })

  it('LLM 失败 → 降级无描述版仍落缓存', async () => {
    const root = makeKb()
    const dataDir = mkdtempSync(join(tmpdir(), 'wekb-data2-'))
    vi.stubGlobal('fetch', vi.fn(async () => new Response('err', { status: 500 })))
    const map = await ensureKbMap(root, dataDir, { baseUrl: 'https://x/v1', apiKey: 'k', textModel: 'm', visionModel: 'm' })
    expect(map.folders.map((f) => f.folder).sort()).toEqual(['human', 'wiki'])
    expect(loadKbMapCache(dataDir, ['human', 'wiki'])).not.toBeNull()
    vi.unstubAllGlobals()
  })
})

describe('writeMaterialToDir KB 分类直写', () => {
  it('写入指定目录；资产可集中到指定 assets 目录', () => {
    const root = mkdtempSync(join(tmpdir(), 'wekb-kbroot-'))
    const img = join(root, 'x.jpg')
    writeFileSync(img, 'img-bytes')
    const r = writeMaterialToDir(
      join(root, 'wiki'),
      { dateStr: '2026-12-09', title: '测试素材', tags: ['wechat'], summary: 's', entityType: 'concept', status: 'pending', sources: ['wechat://1'], body: '正文', metaLines: [], createdIso: new Date().toISOString() },
      img,
      join(root, '_raw', 'wechat', 'assets'),
    )
    expect(existsSync(r.filePath)).toBe(true)
    expect(r.filePath).toContain(join('wiki', '2026-12-09-测试素材'))
    expect(readFileSync(r.filePath, 'utf8')).toContain('![[assets/')
    expect(existsSync(join(root, '_raw', 'wechat', 'assets'))).toBe(true)
    expect(existsSync(join(root, 'wiki', 'assets'))).toBe(false)
  })

  it('appendGithubMonthly 与直写共存（回归）', () => {
    const root = mkdtempSync(join(tmpdir(), 'wekb-gh-'))
    const r = appendGithubMonthly(root, '2026-12', { repoName: 'a/b', repoUrl: 'https://github.com/a/b', category: '工具', summary: 's', sourceLabel: 't' })
    expect(r.appended).toBe(true)
    expect(existsSync(join(root, 'GitHub项目', '2026-12.md'))).toBe(true)
  })
})
