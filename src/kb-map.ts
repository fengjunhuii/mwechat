/** 知识库地图（ADR-3：agent 结合实际知识库结构分类入库；别人的知识库自动适配）。
 *
 * 扫描 mobsidian_root 顶层目录（排除系统目录）→ 每目录抽样标题 → LLM 生成用途描述
 * → 缓存 data/kb-map.json（目录集合未变化时直接复用）。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chatText, type LlmConfig } from './llm.js'

export interface KbFolder {
  folder: string
  purpose: string
}

export interface KbMap {
  generatedAt: string
  folders: KbFolder[]
  /** 生成时的目录集合（用于判断缓存是否仍有效） */
  dirSet: string[]
}

const EXCLUDE_DIRS = new Set(['_raw', 'assets', '.obsidian', 'scripts', 'node_modules'])

export function scanKbDirs(mobsidianRoot: string): string[] {
  if (!existsSync(mobsidianRoot)) return []
  return readdirSync(mobsidianRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !EXCLUDE_DIRS.has(e.name) && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort()
}

function sampleTitles(dir: string, folder: string): string[] {
  const p = join(dir, folder)
  try {
    return readdirSync(p)
      .filter((f) => f.endsWith('.md'))
      .slice(0, 3)
      .map((f) => f.replace(/^\d{4}-\d{2}-\d{2}-/u, '').replace(/\.md$/u, '').slice(0, 40))
  } catch {
    return []
  }
}

export function loadKbMapCache(dataDir: string, dirSet: string[]): KbMap | null {
  const p = join(dataDir, 'kb-map.json')
  if (!existsSync(p)) return null
  try {
    const cached = JSON.parse(readFileSync(p, 'utf8')) as KbMap
    if (JSON.stringify(cached.dirSet) === JSON.stringify(dirSet)) return cached
  } catch {
    // 缓存坏文件 → 重新生成
  }
  return null
}

export function saveKbMapCache(dataDir: string, map: KbMap): void {
  writeFileSync(join(dataDir, 'kb-map.json'), JSON.stringify(map, null, 1), 'utf8')
}

/** 确保知识库地图可用：缓存命中直接返回；否则扫描+LLM 生成并落缓存。LLM 失败时返回无描述降级版（agent 仍可按目录名判断）。 */
export async function ensureKbMap(mobsidianRoot: string, dataDir: string, llm: LlmConfig): Promise<KbMap> {
  const dirSet = scanKbDirs(mobsidianRoot)
  const cached = loadKbMapCache(dataDir, dirSet)
  if (cached) return cached

  const detail = dirSet.map((f) => {
    const samples = sampleTitles(mobsidianRoot, f)
    return { folder: f, samples }
  })
  let folders: KbFolder[] = detail.map((d) => ({ folder: d.folder, purpose: '' }))
  if (llm.baseUrl && detail.length > 0) {
    try {
      const prompt = [
        '以下是某个 Obsidian 知识库的顶层目录与每个目录的文件标题抽样。为每个目录写一句用途描述（≤30字，中文），供后续素材分类时判断「新素材应该放进哪个目录」。',
        '输出严格 JSON 数组，无多余文本：[{"folder":"目录名","purpose":"用途描述"}]',
        JSON.stringify(detail),
      ].join('\n')
      const raw = await chatText(llm, prompt)
      const start = raw.indexOf('[')
      const end = raw.lastIndexOf(']')
      const arr = JSON.parse(raw.slice(start, end + 1)) as Array<{ folder?: string; purpose?: string }>
      const byFolder = new Map(arr.map((a) => [String(a.folder ?? ''), String(a.purpose ?? '')]))
      folders = detail.map((d) => ({ folder: d.folder, purpose: byFolder.get(d.folder) ?? '' }))
    } catch {
      // LLM 失败：降级为无描述版
    }
  }
  const map: KbMap = { generatedAt: new Date().toISOString(), folders, dirSet }
  saveKbMapCache(dataDir, map)
  return map
}
