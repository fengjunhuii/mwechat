import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { stringify } from 'yaml'

/**
 * 落盘器（规格 P0-5 / §6.1 E1）：只写 `_raw/wechat/` 暂存层，只新增不改动
 * （唯一豁免=补齐自己创建文件的 summary，见 rewriteSummary）。
 */

const ILLEGAL_CHARS = /[/\\:*?"<>|#]/g

export function cleanTitle(raw: string): string {
  return raw
    .replace(ILLEGAL_CHARS, '-')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 50)
    .replace(/[-\s]+$/u, '')
}

/** 同日同标题去重：追加 -2、-3（规格 §6.1 E1）。 */
export function uniqueMaterialPath(dir: string, base: string): string {
  let candidate = join(dir, `${base}.md`)
  let n = 2
  while (existsSync(candidate)) {
    candidate = join(dir, `${base}-${n}.md`)
    n += 1
  }
  return candidate
}

export interface MaterialInput {
  dateStr: string
  title: string
  tags: string[]
  summary: string
  entityType: string
  contentType?: string
  entities?: string[]
  keyPoints?: string[]
  status: 'pending' | 'needs-manual' | 'failed-fetch'
  sources: string[]
  body: string
  remark?: string
  metaLines: string[]
  createdIso: string
}

export interface WriteResult {
  filePath: string
}

export function writeMaterial(mobsidianRoot: string, input: MaterialInput, assetSrc?: string): WriteResult {
  return writeMaterialToDir(join(mobsidianRoot, '_raw', 'wechat'), input, assetSrc)
}

/** 泛化落盘（ADR-3：KB 分类目录直写）；dir 为目标目录，资产仍集中存 _raw/wechat/assets（vault 全局可解析）。 */
export function writeMaterialToDir(targetDir: string, input: MaterialInput, assetSrc?: string, assetsDir?: string): WriteResult {
  mkdirSync(targetDir, { recursive: true })

  let assetLink = ''
  if (assetSrc && existsSync(assetSrc)) {
    const aDir = assetsDir ?? join(targetDir, 'assets')
    mkdirSync(aDir, { recursive: true })
    const timeTag = new Date().toISOString().slice(11, 19).replace(/:/gu, '')
    const hash8 = createHash('sha256').update(readFileSync(assetSrc)).digest('hex').slice(0, 8)
    const ext = (assetSrc.match(/\.(png|jpe?g|gif|webp|bmp)$/iu)?.[1] ?? 'jpg').toLowerCase()
    const assetName = `${input.dateStr}-${timeTag}-${hash8}.${ext === 'jpeg' ? 'jpg' : ext}`
    copyFileSync(assetSrc, join(aDir, assetName))
    assetLink = `![[assets/${assetName}]]\n\n`
  }

  const base = `${input.dateStr}-${cleanTitle(input.title) || '未命名素材'}`
  const filePath = uniqueMaterialPath(targetDir, base)

  const frontmatter = stringify({
    title: input.title,
    created: input.createdIso,
    updated: input.createdIso,
    tags: input.tags,
    summary: input.summary,
    entity_type: input.entityType,
    ...(input.contentType ? { content_type: input.contentType } : {}),
    ...(input.entities && input.entities.length > 0 ? { entities: input.entities } : {}),
    ...(input.keyPoints && input.keyPoints.length > 0 ? { key_points: input.keyPoints } : {}),
    status: input.status,
    sources: input.sources,
  })

  const remark = input.remark ? `\n## 备注\n\n${input.remark}\n` : ''
  const meta = `\n## 元数据\n\n${input.metaLines.map((l) => `- ${l}`).join('\n')}\n`
  const content = `---\n${frontmatter}---\n\n${assetLink}${input.body}\n${remark}${meta}`

  writeFileSync(filePath, content, 'utf8')
  return { filePath }
}

/** E6 豁免通道：补齐本服务创建文件的空 summary（只改 summary 行，其余不动）。 */
export function rewriteSummary(filePath: string, summary: string): void {
  const raw = readFileSync(filePath, 'utf8')
  const updated = raw.replace(/^summary:.*$/mu, `summary: ${JSON.stringify(summary)}`)
  if (updated !== raw) writeFileSync(filePath, updated, 'utf8')
}

/** 翻译回写（v1.2 增量）：替换正文段（frontmatter 之后、## 元数据 之前），frontmatter 与元数据不动。 */
export function rewriteBody(filePath: string, newBody: string): void {
  const raw = readFileSync(filePath, 'utf8')
  const fmEnd = raw.indexOf('---', 4)
  if (fmEnd === -1) return
  const head = raw.slice(0, fmEnd + 3)
  const metaIdx = raw.indexOf('## 元数据')
  const meta = metaIdx === -1 ? '' : '\n\n' + raw.slice(metaIdx)
  writeFileSync(filePath, `${head}\n\n${newBody}\n${meta}`, 'utf8')
}

// ---------- GitHub 项目月度合集（用户需求 2026-12-09：一图一档 → 按月聚合，含介绍/地址/分类） ----------

export interface GithubEntry {
  repoName: string
  repoUrl: string
  stars?: string
  language?: string
  category: string
  summary: string
  /** 来源标注（如「微信图片 2026-12-09」或素材文件名） */
  sourceLabel: string
}

export interface GithubAppendResult {
  appended: boolean
  /** 已存在同 repo 时为 true */
  deduped: boolean
  filePath: string
}

function copyAsset(wechatDir: string, assetSrc: string, dateStr: string): string {
  const assetsDir = join(wechatDir, 'assets')
  mkdirSync(assetsDir, { recursive: true })
  const timeTag = new Date().toISOString().slice(11, 19).replace(/:/gu, '')
  const hash8 = createHash('sha256').update(readFileSync(assetSrc)).digest('hex').slice(0, 8)
  const ext = (assetSrc.match(/\.(png|jpe?g|gif|webp|bmp)$/iu)?.[1] ?? 'jpg').toLowerCase()
  const assetName = `${dateStr}-${timeTag}-${hash8}.${ext === 'jpeg' ? 'jpg' : ext}`
  copyFileSync(assetSrc, join(assetsDir, assetName))
  return `![[assets/${assetName}]]`
}

/** 追加一个 GitHub 项目到月度合集 `<root>/GitHub项目/<ym>.md`；同 repo（按地址）已存在则跳过。 */
export function appendGithubMonthly(
  mobsidianRoot: string,
  ym: string,
  entry: GithubEntry,
  assetSrc?: string,
): GithubAppendResult {
  const dir = join(mobsidianRoot, 'GitHub项目')
  mkdirSync(dir, { recursive: true })
  const filePath = join(dir, `${ym}.md`)
  const exists = existsSync(filePath)
  const existing = exists ? readFileSync(filePath, 'utf8') : ''
  if (existing.includes(entry.repoUrl)) return { appended: false, deduped: true, filePath }

  let assetLink = ''
  if (assetSrc && existsSync(assetSrc)) {
    assetLink = copyAsset(join(mobsidianRoot, '_raw', 'wechat'), assetSrc, ym)
  }

  const section = [
    `## ${entry.repoName}`,
    '',
    `- 地址：${entry.repoUrl}`,
    `- 星数：${entry.stars ?? '—'} ｜ 语言：${entry.language ?? '—'}`,
    `- 分类：${entry.category || '其他'}`,
    `- 介绍：${entry.summary || '（无介绍）'}`,
    ...(assetLink ? [`- 来源截图：${assetLink}`] : []),
    `- 收录：${entry.sourceLabel}`,
    '',
  ].join('\n')

  if (!exists) {
    const head = [
      '---',
      stringify({ title: `GitHub 项目月度合集（${ym}）`, tags: ['github', '项目合集'], status: 'pending' }),
      '---',
      '',
      '',
    ].join('\n')
    writeFileSync(filePath, head + section, 'utf8')
  } else {
    writeFileSync(filePath, existing.replace(/\n*$/u, '\n\n') + section, 'utf8')
  }
  return { appended: true, deduped: false, filePath }
}
