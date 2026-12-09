import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

/**
 * URL 去重（规格 §6.1 E3，MVP v1 规范化写死：trim + 去 fragment，query 全保留——
 * 公众号长链去参会失效，长短链归一为实现期实测后的 P1 增强）。
 */

export function normalizeUrl(raw: string): string {
  return raw.trim().replace(/#.*$/u, '')
}

export function urlHash(raw: string): string {
  return createHash('sha256').update(normalizeUrl(raw)).digest('hex')
}

export interface SeenRecord {
  url_hash: string
  url: string
  first_seen: string
  raw_path: string
}

export class SeenUrls {
  private readonly file: string

  constructor(dataDir: string) {
    this.file = join(dataDir, 'seen-urls.jsonl')
  }

  add(record: SeenRecord): void {
    appendFileSync(this.file, JSON.stringify(record) + '\n', 'utf8')
  }

  /** 窗口内是否已收录（默认 30 天，规格 dedup.window_days）。 */
  seenWithin(hash: string, windowDays: number, now = new Date()): SeenRecord | null {
    if (!existsSync(this.file)) return null
    const cutoff = now.getTime() - windowDays * 86_400_000
    for (const line of readFileSync(this.file, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const rec = JSON.parse(line) as SeenRecord
        if (rec.url_hash === hash && new Date(rec.first_seen).getTime() >= cutoff) return rec
      } catch {
        // 坏行跳过
      }
    }
    return null
  }
}

// ---------- 内容哈希去重（用户需求 2026-12-09：图片/文字素材零去重导致 90% 重复） ----------

export interface HashRecord {
  hash: string
  kind: 'image' | 'text'
  first_seen: string
}

export function contentHash(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

/** 内容哈希索引（append-only，同 SeenUrls 模式；图片字节/文字规范化后哈希）。 */
export class HashIndex {
  private readonly file: string

  constructor(dataDir: string) {
    this.file = join(dataDir, 'seen-hashes.jsonl')
  }

  add(record: HashRecord): void {
    appendFileSync(this.file, JSON.stringify(record) + '\n', 'utf8')
  }

  seenWithin(hash: string, windowDays: number, now = new Date()): HashRecord | null {
    if (!existsSync(this.file)) return null
    const cutoff = now.getTime() - windowDays * 86_400_000
    for (const line of readFileSync(this.file, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const rec = JSON.parse(line) as HashRecord
        if (rec.hash === hash && new Date(rec.first_seen).getTime() >= cutoff) return rec
      } catch {
        // 坏行跳过
      }
    }
    return null
  }
}
