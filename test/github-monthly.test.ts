import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendGithubMonthly } from '../src/disk-writer.js'
import { extractImage, normalizeRepoUrl } from '../src/extract/image.js'
import { parseLlmJson, type LlmConfig } from '../src/llm.js'

describe('parseLlmJson 容错（推理模型 JSON 后带尾巴）', () => {
  it('JSON 后跟说明文字：括号平衡提取首个对象', () => {
    const raw = '{"ocr_text":"a","description":"b"}\n\n以上是识别结果，供参考。'
    expect(parseLlmJson<{ ocr_text: string }>(raw)).toEqual({ ocr_text: 'a', description: 'b' })
  })
  it('JSON 内含嵌套对象与字符串花括号：正确配对', () => {
    const raw = '前缀 {"a":{"b":"x}{y"},"c":1} 尾缀 {"decoy":true}'
    expect(parseLlmJson<{ a: { b: string }; c: number }>(raw)).toEqual({ a: { b: 'x}{y' }, c: 1 })
  })
  it('纯 JSON：行为不变', () => {
    expect(parseLlmJson<{ k: number }>('{"k":7}')).toEqual({ k: 7 })
  })
})

const cfg: LlmConfig = { baseUrl: 'https://mock.local/v1', apiKey: 'k', textModel: 'm', visionModel: 'm' }

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wekb-github-'))
  resetCounter()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

import { resetLlmCallCounterForTest as resetCounter } from '../src/llm.js'

const entry = {
  repoName: 'wrong-nebula/mgbenchmark',
  repoUrl: 'https://github.com/wrong-nebula/mgbenchmark',
  stars: '8,805',
  language: 'Rust',
  category: 'AI/Agent',
  summary: '基准测试工具，只有 1.7MB 的 3D 建模引擎',
  sourceLabel: '存量迁移 2026-12-09（3 张截图）',
}

describe('appendGithubMonthly 月度合集', () => {
  it('首写：建文件带 frontmatter + 项目小节（地址/星数/语言/分类/介绍）', () => {
    const r = appendGithubMonthly(dir, '2026-12', entry)
    expect(r.appended).toBe(true)
    const raw = readFileSync(join(dir, 'GitHub项目', '2026-12.md'), 'utf8')
    expect(raw).toContain('title: GitHub 项目月度合集（2026-12）')
    expect(raw).toContain('## wrong-nebula/mgbenchmark')
    expect(raw).toContain('- 地址：https://github.com/wrong-nebula/mgbenchmark')
    expect(raw).toContain('8,805')
    expect(raw).toContain('分类：AI/Agent')
  })

  it('同 repo 去重：第二次 appended=false 且文件不重复小节', () => {
    appendGithubMonthly(dir, '2026-12', entry)
    const r = appendGithubMonthly(dir, '2026-12', { ...entry, summary: '换个介绍' })
    expect(r).toMatchObject({ appended: false, deduped: true })
    const raw = readFileSync(join(dir, 'GitHub项目', '2026-12.md'), 'utf8')
    expect(raw.match(/## wrong-nebula\/mgbenchmark/gu)).toHaveLength(1)
    expect(raw).not.toContain('换个介绍')
  })

  it('不同 repo 追加成新小节；资产图复制进 assets 并带链接', () => {
    const img = join(dir, 'src.jpg')
    const { writeFileSync } = require('node:fs') as typeof import('node:fs')
    writeFileSync(img, 'fake-image-bytes')
    appendGithubMonthly(dir, '2026-12', entry)
    const r = appendGithubMonthly(dir, '2026-12', { ...entry, repoName: 'foo/bar', repoUrl: 'https://github.com/foo/bar' }, img)
    expect(r.appended).toBe(true)
    const raw = readFileSync(join(dir, 'GitHub项目', '2026-12.md'), 'utf8')
    expect(raw).toContain('## foo/bar')
    expect(raw).toContain('来源截图：![[assets/')
    const assets = readdirSync(join(dir, '_raw', 'wechat', 'assets'))
    expect(assets).toHaveLength(1)
    expect(existsSync(join(dir, '_raw', 'wechat', 'assets', assets[0]))).toBe(true)
  })
})

describe('GitHub 识别（视觉提取扩展）', () => {
  it('normalizeRepoUrl：补协议、去噪声、owner 单段返回 null', () => {
    expect(normalizeRepoUrl('github.com/wrong-nebula/mgbenchmark', '')).toEqual({
      repoUrl: 'https://github.com/wrong-nebula/mgbenchmark',
      repoName: 'wrong-nebula/mgbenchmark',
    })
    expect(normalizeRepoUrl('https://github.com/a/b).', '')?.repoUrl).toBe('https://github.com/a/b')
    expect(normalizeRepoUrl('github.com/wrong-nebula', '')).toBeNull()
    expect(normalizeRepoUrl('', 'x/y')).toEqual({ repoUrl: 'https://github.com/x/y', repoName: 'x/y' })
  })

  it('extractImage：github 字段解析 + 残缺地址规范化', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        ocr_text: 'github.com/wrong-nebula 8,805 Rust',
        description: 'GitHub 项目分享卡片',
        entity_type: 'tool',
        content_type: 'github-project',
        topic: '开源项目',
        category: '工具',
        github: { repo_url: 'github.com/wrong-nebula/mgbenchmark', repo_name: '', stars: '8,805', language: 'Rust', summary: '基准工具' },
      }) } }],
    }), { status: 200 })))
    const img = join(dir, 'x.jpg')
    const { writeFileSync } = require('node:fs') as typeof import('node:fs')
    writeFileSync(img, 'bytes')
    const r = await extractImage(cfg, img)
    expect(r.github).toBeDefined()
    expect(r.github?.repoUrl).toBe('https://github.com/wrong-nebula/mgbenchmark')
    expect(r.github?.repoName).toBe('wrong-nebula/mgbenchmark')
    expect(r.category).toBe('工具')
  })

  it('残缺到只有 owner：github 为 undefined（不并入合集）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        ocr_text: '', description: '随便一张图', entity_type: 'concept', content_type: 'other', topic: 'x', category: '其他',
        github: { repo_url: 'github.com/wrong-nebula', repo_name: '', stars: '', language: '', summary: '仓库路径不完整' },
      }) } }],
    }), { status: 200 })))
    const img = join(dir, 'y.jpg')
    const { writeFileSync } = require('node:fs') as typeof import('node:fs')
    writeFileSync(img, 'bytes')
    const r = await extractImage(cfg, img)
    expect(r.github).toBeUndefined()
  })
})
