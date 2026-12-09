/** 存量迁移（用户需求 2026-12-09）：_raw/wechat 一图一档的 GitHub 图片素材
 * → 聚合到 GitHub项目/YYYY-MM.md（介绍/地址/星数/语言/分类，同 repo 去重）
 * → 已消费的图片素材 + 视觉失败残根移入 _raw/wechat/_migrated/（只移动不删除）。
 * 运行：npx tsx scripts/aggregate-github-migrate.ts
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../src/config.js'
import { loadDotEnv } from '../src/env.js'
import { chatText, makeLlmConfig } from '../src/llm.js'
import { appendGithubMonthly, type GithubEntry } from '../src/disk-writer.js'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_RE = /github\.com\/([\w.-]+)\/([\w.-]+)/i

interface RepoCandidate {
  repo: string
  texts: string[]
  sourceFiles: string[]
}

function bodyText(raw: string): string {
  const fmEnd = raw.indexOf('---', 4)
  const body = fmEnd === -1 ? raw : raw.slice(raw.indexOf('\n', fmEnd) + 1)
  return body.replace(/## 元数据[\s\S]*$/u, '').trim()
}

async function main(): Promise<void> {
  loadDotEnv(repoRoot)
  const config = loadConfig(repoRoot)
  const llm = makeLlmConfig(config)
  const wechatDir = join(config.mobsidianRoot, '_raw', 'wechat')
  const migratedDir = join(wechatDir, '_migrated')

  const files = readdirSync(wechatDir).filter((f) => f.endsWith('.md'))
  const candidates = new Map<string, RepoCandidate>()
  const failureStubs: string[] = []
  let scanned = 0

  for (const f of files) {
    scanned += 1
    const raw = readFileSync(join(wechatDir, f), 'utf8')
    if (/^title: 图片素材（处理失败已归档）/mu.test(raw)) {
      failureStubs.push(f)
      continue
    }
    const m = raw.match(REPO_RE)
    if (!m) continue
    const repo = `${m[1]}/${m[2].replace(/[).,'"」』]+$/u, '')}`.toLowerCase()
    const key = repo.toLowerCase()
    const text = bodyText(raw).slice(0, 500)
    const c = candidates.get(key) ?? { repo, texts: [], sourceFiles: [] }
    c.texts.push(text)
    c.sourceFiles.push(f)
    candidates.set(key, c)
  }

  const unique = [...candidates.values()]
  console.log(`扫描 ${scanned} 个文档：GitHub 相关 ${unique.length} 个唯一 repo（源文件 ${unique.reduce((n, c) => n + c.sourceFiles.length, 0)} 个）＋ 失败残根 ${failureStubs.length} 个`)

  // LLM 批量清洗：每个 repo 输出 {name,url,stars,language,summary,category}
  const entries: GithubEntry[] = []
  const BATCH = 8
  for (let i = 0; i < unique.length; i += BATCH) {
    const batch = unique.slice(i, i + BATCH)
    const input = JSON.stringify(batch.map((c) => ({
      repo: c.repo,
      texts: c.texts.slice(0, 3).map((t) => t.slice(0, 260)),
    })))
    const prompt = [
      '以下是微信截图素材中提取的 GitHub 项目候选（repo 路径 + OCR/描述文本）。对每个 repo 输出清洗后的条目。',
      'category 从：AI/Agent、前端、后端、工具、数据、多媒体、硬件、学习资源、其他 中选一个。',
      'summary ≤80 字中文介绍（从 texts 提炼，不要编造）；stars/language 从原文提取，没有则空串。',
      '输出严格 JSON 数组，无多余文本：[{"repo":"owner/repo","name":"owner/repo","stars":"","language":"","summary":"","category":""}]',
      input,
    ].join('\n')
    try {
      const raw = await chatText(llm, prompt)
      const start = raw.indexOf('[')
      const end = raw.lastIndexOf(']')
      const arr = JSON.parse(raw.slice(start, end + 1)) as Array<{ repo?: string; name?: string; stars?: string; language?: string; summary?: string; category?: string }>
      for (const item of arr) {
        const key = String(item.repo ?? '').toLowerCase().replace(/^https?:\/\/github\.com\//i, '')
        const c = candidates.get(key) ?? unique.find((u) => u.repo.toLowerCase() === key)
        if (!c) continue
        entries.push({
          repoName: c.repo,
          repoUrl: `https://github.com/${c.repo}`,
          stars: item.stars || undefined,
          language: item.language || undefined,
          category: item.category || '其他',
          summary: (item.summary || '').slice(0, 100),
          sourceLabel: `存量迁移 ${new Date().toISOString().slice(0, 10)}（${c.sourceFiles.length} 张截图）`,
        })
      }
    } catch (err) {
      console.error(`批次 ${i / BATCH} LLM 清洗失败（该批 repo 用原文兜底）：`, err instanceof Error ? err.message : err)
      for (const c of batch) {
        entries.push({
          repoName: c.repo,
          repoUrl: `https://github.com/${c.repo}`,
          category: '其他',
          summary: (c.texts[0] ?? '').replace(/\s+/gu, ' ').slice(0, 90),
          sourceLabel: `存量迁移（${c.sourceFiles.length} 张截图）`,
        })
      }
    }
  }

  console.log(`清洗得到 ${entries.length} 个项目条目，写入月度合集…`)
  let appended = 0
  let deduped = 0
  for (const e of entries) {
    const r = appendGithubMonthly(config.mobsidianRoot, '2026-12', e)
    if (r.appended) appended += 1
    else deduped += 1
  }
  console.log(`写入：新增 ${appended}，去重跳过 ${deduped} → ${join(config.mobsidianRoot, 'GitHub项目', '2026-12.md')}`)

  // 迁移已消费源文件 + 失败残根
  const toMove = new Set<string>()
  for (const c of candidates.values()) for (const f of c.sourceFiles) toMove.add(f)
  for (const f of failureStubs) toMove.add(f)
  mkdirSync(migratedDir, { recursive: true })
  let moved = 0
  for (const f of toMove) {
    const src = join(wechatDir, f)
    let dst = join(migratedDir, f)
    let n = 2
    while (existsSync(dst)) dst = join(migratedDir, f.replace(/\.md$/, `-${n}.md`)), n += 1
    renameSync(src, dst)
    moved += 1
  }
  console.log(`迁移 ${moved} 个已消费文档 → _migrated/（只移动不删除）`)
  console.log('完成。')
}

void main().catch((err) => {
  console.error('迁移异常：', err)
  process.exitCode = 1
})
