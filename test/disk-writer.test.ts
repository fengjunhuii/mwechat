import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanTitle, uniqueMaterialPath, writeMaterial, rewriteSummary } from '../src/disk-writer.js'

let mobRoot: string
beforeEach(() => {
  mobRoot = mkdtempSync(join(tmpdir(), 'wekb-writer-'))
})
afterEach(() => {
  rmSync(mobRoot, { recursive: true, force: true })
})

describe('cleanTitle（规格 §6.1 E1）', () => {
  it('非法字符集替换为 -', () => {
    expect(cleanTitle('a/b\\c:d*e?f"g<h>i|j#k')).toBe('a-b-c-d-e-f-g-h-i-j-k')
  })
  it('超 50 字符截断', () => {
    expect(cleanTitle('x'.repeat(80)).length).toBe(50)
  })
  it('普通中文标题保留', () => {
    expect(cleanTitle('量产智驾的拐点假说')).toBe('量产智驾的拐点假说')
  })
})

describe('uniqueMaterialPath（同日同标题 -2 后缀）', () => {
  it('同名第二个文件追加 -2', () => {
    const dir = join(mobRoot, '_raw', 'wechat')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '2026-12-08-test.md'), 'x')
    const p = uniqueMaterialPath(dir, '2026-12-08-test')
    expect(p.endsWith('2026-12-08-test-2.md')).toBe(true)
  })
})

describe('writeMaterial（frontmatter 八字段 + 元数据块 + 只新增）', () => {
  it('写入 _raw/wechat/ 且 frontmatter 含八字段', () => {
    const r = writeMaterial(mobRoot, {
      dateStr: '2026-12-08',
      title: '测试文章',
      tags: ['wechat', '知识管理'],
      summary: '一句话摘要',
      entityType: 'concept',
      status: 'pending',
      sources: ['wechat://m1', 'https://a.com'],
      body: '正文内容',
      metaLines: ['发送时间：2026-12-08', '消息类型：url'],
      createdIso: '2026-12-08T08:00:00.000Z',
    })
    expect(existsSync(r.filePath)).toBe(true)
    const raw = readFileSync(r.filePath, 'utf8')
    for (const field of ['title:', 'created:', 'updated:', 'tags:', 'summary:', 'entity_type:', 'status:', 'sources:']) {
      expect(raw).toContain(field)
    }
    expect(raw).toContain('status: pending')
    expect(raw).toContain('## 元数据')
    expect(raw).toContain('- 消息类型：url')
    expect(raw).toContain('正文内容')
  })

  it('assets：图片复制入 assets/ 且正文含 wikilink 引用', () => {
    const img = join(mobRoot, 'src.png')
    writeFileSync(img, 'fakepng')
    const r = writeMaterial(
      mobRoot,
      {
        dateStr: '2026-12-08',
        title: '图片素材',
        tags: ['wechat'],
        summary: '',
        entityType: 'concept',
        status: 'pending',
        sources: ['wechat://m2'],
        body: 'OCR 内容',
        metaLines: [],
        createdIso: '2026-12-08T08:00:00.000Z',
      },
      img,
    )
    const raw = readFileSync(r.filePath, 'utf8')
    expect(raw).toContain('![[assets/')
    expect(existsSync(join(mobRoot, '_raw', 'wechat', 'assets'))).toBe(true)
  })

  it('rewriteSummary 只改 summary 字段（E6 豁免通道边界）', () => {
    const r = writeMaterial(mobRoot, {
      dateStr: '2026-12-08',
      title: '待补摘要',
      tags: ['wechat'],
      summary: '',
      entityType: 'concept',
      status: 'pending',
      sources: ['wechat://m3'],
      body: '正文',
      metaLines: [],
      createdIso: '2026-12-08T08:00:00.000Z',
    })
    rewriteSummary(r.filePath, '补齐的摘要')
    const raw = readFileSync(r.filePath, 'utf8')
    expect(raw).toContain('summary: "补齐的摘要"')
    expect(raw).toContain('正文')
  })
})
