import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { AppConfig } from './config.js'
import type { MessageQueue, QueueRecord } from './queue.js'
import { chatText, parseLlmJson, type LlmConfig } from './llm.js'
import { classifyContent, analyzeTextNote } from './extract/classify.js'
import { extractFromHtml, fetchHtml, detectPaywall, FetchError } from './extract/url.js'
import { extractImage } from './extract/image.js'
import { sanitize } from './sanitize.js'
import { contentHash, HashIndex, urlHash, SeenUrls } from './dedup.js'
import { cleanShareText, isMediaHost } from './share-clean.js'
import { writeMaterial, rewriteSummary, rewriteBody, appendGithubMonthly, writeMaterialToDir } from './disk-writer.js'
import { isMostlyEnglish, translateToChinese } from './translate.js'
import { ensureKbMap } from './kb-map.js'
import { runAgent } from './agent/loop.js'
import { REPLY_TEMPLATES, type AgentFlows } from './agent/tools.js'
import { log } from './logger.js'

const URL_PATTERN = /https?:\/\/\S+/

export interface ConsumerDeps {
  queue: MessageQueue
  config: AppConfig
  dataDir: string
  reply: (text: string) => Promise<void>
  llm: LlmConfig
  seen: SeenUrls
  hashes: HashIndex
}

const localDateStr = (d = new Date()): string => d.toLocaleDateString('sv')

/** M2 消费循环（规格 §4 步骤3-11）：单消费者、msg_id 幂等、append-only 状态迁移。 */
export function startConsumer(deps: ConsumerDeps): () => void {
  let busy = false
  const summaryRetryPaths: string[] = []
  // 图片批量完成汇总（用户反馈防刷屏）：完成不逐张回执，图片队列清空时合并一条
  const imageDoneSummaries: string[] = []
  const safeReply = async (text: string): Promise<void> => {
    try {
      await deps.reply(text)
    } catch (err) {
      log(`回执发送失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const tryClassify = async (content: string) => {
    // E6：LLM 失败内联重试 1 次，仍失败 → 落盘空摘要 + 进补摘要队列
    try {
      return { ok: true as const, ...(await classifyContent(deps.llm, content)) }
    } catch {
      try {
        return { ok: true as const, ...(await classifyContent(deps.llm, content)) }
      } catch {
        return {
          ok: false as const,
          summary: '',
          entityType: 'concept' as const,
          contentType: 'other' as const,
          topic: '未分类',
          topics: [],
          entities: [],
          keyPoints: [],
        }
      }
    }
  }

  /** ADR-3：结合知识库实际结构为素材选分类目录（LLM 单调用；失败/不匹配回落收件箱）。 */
  const pickFolderFor = async (content: string): Promise<string> => {
    const inbox = deps.config.kb.inboxDir
    try {
      const map = await ensureKbMap(deps.config.mobsidianRoot, deps.dataDir, deps.llm)
      if (map.folders.length === 0) return inbox
      const prompt = [
        '知识库分类目录：' + map.folders.map((f) => `${f.folder}（${f.purpose || '未描述'}）`).join('；'),
        '素材内容：' + content,
        '输出严格 JSON（无多余文本）：{"folder":"最合适的目录名"}；都不合适则输出 {"folder":"' + inbox + '"}',
      ].join('\n')
      const raw = await chatText(deps.llm, prompt)
      const picked = String(parseLlmJson<{ folder?: string }>(raw).folder ?? '').trim()
      const valid = map.folders.some((x) => x.folder === picked) || picked === inbox
      return valid ? picked : inbox
    } catch {
      return inbox
    }
  }

  const processRecord = async (r: QueueRecord): Promise<void> => {
    const t0 = Date.now()
    if (r.type === 'image') return processImage(r, t0)
    return processTextual(r, t0)
  }

  const processTextual = async (r: QueueRecord, t0: number): Promise<void> => {
    const payloadPath = r.payload_path ?? ''
    const rawText = payloadPath && existsSync(payloadPath) ? readFileSync(payloadPath, 'utf8') : ''
    const dateStr = localDateStr()

    if (!rawText.trim()) {
      // 无内容载荷（服务重启瞬间收到的消息，内容未落盘）：不落垃圾文件，请用户重发
      await deps.reply(`⚠️ 该消息送达时服务正在升级，内容未能保存。请重发一次`)
      deps.queue.markState(r.msg_id, r.type, 'done')
      return
    }

    if (r.type === 'url') {
      const url = rawText.match(URL_PATTERN)?.[0] ?? ''
      if (!url) return processAsNote(r, dateStr, rawText, t0)
      const remark = rawText.replace(url, '').replace(URL_PATTERN, '').trim()

      const hash = urlHash(url)
      const seen = deps.seen.seenWithin(hash, deps.config.dedup.windowDays)
      if (seen) {
        await deps.reply(`↩️ 该链接已收录过（${seen.first_seen.slice(0, 10)}），未重复入库`)
        deps.queue.markState(r.msg_id, r.type, 'done')
        return
      }

      // 分享口令清洗（规格 v1.3）：提取【标题】+ 剥离口令噪声
      const share = cleanShareText(rawText)

      // 媒体短链（抖音等）：bot 抓不到视频内容，落媒体指针素材（needs-manual）
      if (isMediaHost(url)) {
        const cls = await tryClassify(share.description || url)
        deps.seen.add({ url_hash: hash, url, first_seen: new Date().toISOString(), raw_path: '' })
        const mediaTitle = share.title ?? `媒体分享（${safeHost(url)}）`
        const { filePath } = writeMaterial(deps.config.mobsidianRoot, {
          dateStr,
          title: mediaTitle,
          tags: ['wechat', ...(cls.topics.length > 0 ? cls.topics : [cls.topic])],
          summary: cls.summary,
          entityType: cls.entityType,
          contentType: 'media',
          status: 'needs-manual',
          sources: [`wechat://${r.msg_id}`, url],
          body: `媒体分享内容（视频/图文，bot 无法直接提取）。\n\n标题：${share.title ?? ''}\n描述：${share.description || '（无）'}\n链接：${url}`,
          remark,
          metaLines: metaLines(r, t0, r.attempts),
          createdIso: new Date().toISOString(),
        })
        if (!cls.ok) summaryRetryPaths.push(filePath)
        await safeReply(`📥 媒体分享已存档：${mediaTitle}\n▶️ 视频内容需人工查看，bot 暂无法提取`)
        deps.queue.markState(r.msg_id, r.type, 'done')
        return
      }

      let html = ''
      let status: number | undefined
      try {
        const fetched = await fetchHtml(url, deps.config.limits.fetchTimeoutS)
        html = fetched.html
        status = fetched.status
      } catch (err) {
        const isClientError = err instanceof FetchError && typeof err.httpStatus === 'number' && err.httpStatus >= 400 && err.httpStatus < 500
        const attempts = r.attempts + 1
        if (!isClientError && attempts <= 3) {
          const delayS = deps.config.retry.backoffSeconds[Math.min(attempts - 1, deps.config.retry.backoffSeconds.length - 1)] ?? 60
          deps.queue.markState(r.msg_id, r.type, 'deferred', {
            payloadPath: r.payload_path,
            attempts,
            nextRetryAt: new Date(Date.now() + delayS * 1000).toISOString(),
          })
          return
        }
        deps.seen.add({ url_hash: hash, url, first_seen: new Date().toISOString(), raw_path: '' })
        writeMaterial(deps.config.mobsidianRoot, {
          dateStr,
          title: `链接待补（${safeHost(url)}）`,
          tags: ['wechat'],
          summary: '',
          entityType: 'concept',
          status: 'failed-fetch',
          sources: [`wechat://${r.msg_id}`, url],
          body: `链接抓取失败（网络/超时）。\n\n原文：${url}`,
          metaLines: metaLines(r, t0, attempts),
          createdIso: new Date().toISOString(),
        })
        await deps.reply(`⚠️ 收录受限：网络抓取失败\n🔗 链接已存档，补录：发 补 <原链接> <正文>`)
        deps.queue.markState(r.msg_id, r.type, 'done')
        return
      }

      const { title, body, sourceHost } = extractFromHtml(html, url)
      const safe = sanitize(body)

      if (detectPaywall(body, status)) {
        deps.seen.add({ url_hash: hash, url, first_seen: new Date().toISOString(), raw_path: '' })
        writeMaterial(deps.config.mobsidianRoot, {
          dateStr,
          title: title || `链接待补（${sourceHost}）`,
          tags: ['wechat'],
          summary: '',
          entityType: 'concept',
          status: 'needs-manual',
          sources: [`wechat://${r.msg_id}`, url],
          body: `正文受保护未能抓取。\n\n原文：${url}${remark ? `\n\n## 备注\n\n${remark}` : ''}`,
          metaLines: metaLines(r, t0, 0),
          createdIso: new Date().toISOString(),
        })
        await deps.reply(`⚠️ 收录受限：正文受保护（付费墙/登录）\n🔗 链接与标题已存档。补录：发 补 <原链接> <正文>`)
        deps.queue.markState(r.msg_id, r.type, 'done')
        return
      }

      const cls = await tryClassify(safe.text)
      deps.seen.add({ url_hash: hash, url, first_seen: new Date().toISOString(), raw_path: '' })
      const tags = ['wechat', ...(cls.topics.length > 0 ? cls.topics : [cls.topic])]
      const { filePath } = writeMaterial(deps.config.mobsidianRoot, {
        dateStr,
        title: title || `文章（${sourceHost}）`,
        tags,
        summary: cls.summary,
        entityType: cls.entityType,
        contentType: cls.contentType,
        entities: cls.entities,
        keyPoints: cls.keyPoints,
        status: 'pending',
        sources: [`wechat://${r.msg_id}`, url],
        body: safe.text,
        remark,
        metaLines: metaLines(r, t0, r.attempts),
        createdIso: new Date().toISOString(),
      })
      if (!cls.ok) {
        summaryRetryPaths.push(filePath)
        await deps.reply(`⚠️ 摘要生成失败，素材已存，稍后补摘要`)
      } else {
        await deps.reply(
          `✅ 已收录 · 待结构化\n📄 ${title || sourceHost}\n📦 类型：${cls.contentType}\n🏷️ 预分类：${cls.entityType} / ${cls.topic}\n📝 ${cls.summary || '（无摘要）'}\n🕐 ${dateStr}`,
        )
      }
      deps.queue.markState(r.msg_id, r.type, 'done')

      // 英文文章后台翻译（v1.2 增量，用户拍板只存译文）：回执不受影响，译文就绪后回写正文并补发通知
      if (deps.config.translate.enabled && isMostlyEnglish(safe.text)) {
        void translateToChinese(deps.llm, safe.text)
          .then(async (translation) => {
            rewriteBody(filePath, translation)
            await deps.reply('🌐 译文已就绪')
          })
          .catch((err: unknown) => {
            log(`翻译失败（保留英文原文）：${err instanceof Error ? err.message : String(err)}`)
          })
      }
      return
    }

    // 内容哈希去重（用户需求 2026-12-09：图片/文字素材零去重导致 90% 重复）
    const safeText = sanitize(rawText)
    const textHash = contentHash(safeText.text)
    const seenText = deps.hashes.seenWithin(textHash, deps.config.dedup.windowDays)
    if (seenText) {
      await deps.reply(`↩️ 该内容近期已收录过（${seenText.first_seen.slice(0, 10)}），未重复入库`)
      deps.queue.markState(r.msg_id, r.type, 'done')
      return
    }
    // ADR-1/3：agent 路由循环（意图判定 + KB 感知直写）；降级零副作用回落旧速记流程
    if (deps.config.agent.enabled) {
      const result = await runAgent({
        llm: deps.llm,
        flows: agentFlowsFor(r, dateStr, rawText, t0),
        messageText: safeText.text.slice(0, 8000),
      })
      log(`agent 路由：${result.status}/${result.reason}（${result.steps}步）msg=${r.msg_id}`)
      if (result.status === 'done') {
        if (result.reason === 'committed') {
          // 入库成功：登记内容哈希（重复发送去重）
          deps.hashes.add({ hash: textHash, kind: 'text', first_seen: new Date().toISOString() })
        } else {
          // replied/answered：流程内已回复，此处标队；回执/查询内容不计哈希
          deps.queue.markState(r.msg_id, r.type, 'done')
        }
        return
      }
    }
    await processAsNote(r, dateStr, rawText, t0)
    deps.hashes.add({ hash: textHash, kind: 'text', first_seen: new Date().toISOString() })
  }

  const processAsNote = async (r: QueueRecord, dateStr: string, rawText: string, t0: number): Promise<void> => {
    const safe = sanitize(rawText)
    // v1.3：文字素材走「分析+重组」——项目/工具/能力介绍重组为结构化卡片，个人速记保持原文
    let analysis: Awaited<ReturnType<typeof analyzeTextNote>>
    try {
      analysis = await analyzeTextNote(deps.llm, safe.text)
    } catch {
      try {
        analysis = await analyzeTextNote(deps.llm, safe.text)
      } catch {
        analysis = {
          summary: '',
          entityType: 'concept' as const,
          contentType: 'note' as const,
          topic: '未分类',
          topics: [],
          entities: [],
          keyPoints: [],
          reorganizedBody: null,
        }
      }
    }
    const body = analysis.reorganizedBody ?? safe.text
    const { filePath } = writeMaterial(deps.config.mobsidianRoot, {
      dateStr,
      title: cleanNoteTitle(analysis.reorganizedBody ? `${analysis.entities[0] ?? ''} ${analysis.topic}` : safe.text),
      tags: ['wechat', ...(analysis.topics.length > 0 ? analysis.topics : [analysis.topic])],
      summary: analysis.summary,
      entityType: analysis.entityType,
      contentType: analysis.contentType,
      entities: analysis.entities,
      keyPoints: analysis.keyPoints,
      status: 'pending',
      sources: [`wechat://${r.msg_id}`],
      body,
      metaLines: metaLines(r, t0, r.attempts, safe.hits),
      createdIso: new Date().toISOString(),
    })
    if (!analysis.summary) {
      summaryRetryPaths.push(filePath)
      await deps.reply(`⚠️ 摘要生成失败，素材已存，稍后补摘要`)
      return
    }
    await deps.reply(
      analysis.reorganizedBody
        ? `✅ 已收录 · 已重组\n📦 类型：${analysis.contentType}\n🏷️ ${analysis.entityType} / ${analysis.topic}\n📝 ${analysis.summary}`
        : `✅ 已收录 · 速记\n🏷️ 建议归类：${analysis.entityType} / ${analysis.topic}`,
    )
    deps.queue.markState(r.msg_id, r.type, 'done')
  }

  const processImage = async (r: QueueRecord, t0: number): Promise<void> => {
    const dateStr = localDateStr()
    const payloadPath = r.payload_path ?? ''
    if (!payloadPath || !existsSync(payloadPath)) {
      await safeReply(`⚠️ 图片内容未能获取，请重发`)
      deps.queue.markState(r.msg_id, r.type, 'failed')
      return
    }
    // 图片哈希去重（在视觉调用之前——重复截图直接跳过，省一次视觉 LLM）
    const imgHash = contentHash(readFileSync(payloadPath))
    const seenImg = deps.hashes.seenWithin(imgHash, deps.config.dedup.windowDays)
    if (seenImg) {
      imageDoneSummaries.push('图片已收录过（去重跳过）')
      deps.queue.markState(r.msg_id, r.type, 'done')
      return
    }
    // 视觉 LLM 超时/失败：原图归档 + 不阻塞队列（批量场景下重试会卡死整个消费循环）
    let extracted: Awaited<ReturnType<typeof extractImage>>
    try {
      extracted = await extractImage(deps.llm, payloadPath)
    } catch (err) {
      const { filePath } = writeMaterial(deps.config.mobsidianRoot, {
        dateStr,
        title: `图片素材（处理失败已归档）`,
        tags: ['wechat'],
        summary: '',
        entityType: 'concept',
        status: 'pending',
        sources: [`wechat://${r.msg_id}`],
        body: `图片处理失败（${err instanceof Error ? err.message : String(err)}），原图已归档，可人工查看。`,
        metaLines: metaLines(r, t0, r.attempts),
        createdIso: new Date().toISOString(),
      }, payloadPath)
      imageDoneSummaries.push(`图片素材（处理失败已归档）→ ${filePath}`)
      await safeReply(`⚠️ 一张图片处理超时，原图已归档（不阻塞其余图片）`)
      deps.queue.markState(r.msg_id, r.type, 'done')
      return
    }
    // GitHub 项目图片：并入月度合集（用户需求 2026-12-09），不再一图一档；非项目图片走原流程
    if (extracted.github) {
      const g = extracted.github
      const res = appendGithubMonthly(
        deps.config.mobsidianRoot,
        dateStr.slice(0, 7),
        {
          repoName: g.repoName,
          repoUrl: g.repoUrl,
          stars: g.stars,
          language: g.language,
          category: extracted.category || extracted.topic,
          summary: g.summary,
          sourceLabel: `微信图片 ${dateStr}`,
        },
        payloadPath,
      )
      imageDoneSummaries.push(`${g.repoName}（GitHub 项目 → 月度合集${res.deduped ? '·已存在去重' : ''}）`)
      deps.hashes.add({ hash: imgHash, kind: 'image', first_seen: new Date().toISOString() })
      deps.queue.markState(r.msg_id, r.type, 'done')
      return
    }
    const safeOcr = sanitize(extracted.ocrText)
    const hasText = extracted.ocrText.length >= deps.config.limits.ocrMinChars
    const cls = await tryClassify(`${extracted.description}\n${safeOcr.text}`)
    const title = hasText ? cleanNoteTitle(safeOcr.text) || '图片素材' : `图片素材（${extracted.description.slice(0, 30)}）`
    // ADR-3：KB 感知分类直写（结合实际知识库结构选目录；非 GitHub 图片不再一图一档堆 _raw）
    const folder = await pickFolderFor(`${extracted.description}\n${safeOcr.text.slice(0, 300)}`)
    const { filePath } = writeMaterialToDir(
      join(deps.config.mobsidianRoot, folder),
      {
        dateStr,
        title,
        tags: ['wechat', cls.topic],
        summary: cls.ok ? extracted.description : '',
        entityType: cls.entityType,
        contentType: extracted.contentType,
        status: 'pending',
        sources: [`wechat://${r.msg_id}`],
        body: hasText
          ? `## OCR 文字\n\n${safeOcr.text}\n\n## 视觉描述\n\n${extracted.description}`
          : `## 视觉描述\n\n${extracted.description}\n\n（图片无有效文字，低信息量素材）`,
        metaLines: metaLines(r, t0, r.attempts, safeOcr.hits),
        createdIso: new Date().toISOString(),
      },
      payloadPath,
      join(deps.config.mobsidianRoot, '_raw', 'wechat', 'assets'),
    )
    if (!cls.ok) summaryRetryPaths.push(filePath)
    deps.hashes.add({ hash: imgHash, kind: 'image', first_seen: new Date().toISOString() })
    imageDoneSummaries.push(`${title} → ${folder}/（OCR ${safeOcr.text.length} 字${hasText ? '' : ' · 低信息量'}）`)
    if (!cls.ok) await safeReply(`⚠️ 一张图片摘要生成失败，素材已存`)
  }

  /** agent flows 适配器（ADR-1）：commit 工具内一次性完成「写盘+队标」（红线 2）。
   * saveNote 复用 processAsNote 全流程；archiveJunk 归档落盘不丢弃（红线 5）。 */
  const agentFlowsFor = (r: QueueRecord, dateStr: string, rawText: string, t0: number): AgentFlows => ({
    async ingestUrl() {
      // 不可达路径：含 URL 文本已被前置廉价判定分流（红线 1）；模型幻觉调此工具时安全拒绝
      return { ok: false, detail: '含 URL 的消息由前置判定直接走 URL 流程，不经 agent' }
    },
    async saveNote() {
      await processAsNote(r, dateStr, rawText, t0)
      return { ok: true, detail: '速记已收录' }
    },
    async archiveJunk(label, reason) {
      writeMaterial(deps.config.mobsidianRoot, {
        dateStr,
        title: `归档：${label}`,
        tags: ['wechat', 'junk', label],
        summary: reason || label,
        entityType: 'concept',
        contentType: 'note',
        status: 'pending',
        sources: [`wechat://${r.msg_id}`],
        body: `## 归档原因\n\n${reason || label}\n\n## 原文\n\n${sanitize(rawText).text}`,
        metaLines: metaLines(r, t0, r.attempts),
        createdIso: new Date().toISOString(),
      })
      deps.queue.markState(r.msg_id, r.type, 'done')
      await safeReply(`🗄️ 已归档（${label}）`)
      return { ok: true, detail: '已归档' }
    },
    async checkSeen(url) {
      const seen = deps.seen.seenWithin(urlHash(url), deps.config.dedup.windowDays)
      return { seen: seen != null, firstSeen: seen?.first_seen }
    },
    async sendReply(templateId) {
      const tpl = REPLY_TEMPLATES[templateId]
      if (!tpl) return { ok: false, detail: `未知模板 ${templateId}` }
      await safeReply(tpl)
      return { ok: true, detail: '已发送' }
    },
    // ADR-2 双向通信：检索/读文/受限自由文本回答（查询消息不落库）
    async searchMaterials(query) {
      const terms = query.split(/\s+/u).map((t) => t.toLowerCase()).filter((t) => t.length >= 2)
      if (terms.length === 0) return []
      const dirs = [join(deps.config.mobsidianRoot, '_raw', 'wechat'), join(deps.config.mobsidianRoot, 'GitHub项目')]
      const hits: Array<{ name: string; snippet: string; score: number }> = []
      for (const dir of dirs) {
        if (!existsSync(dir)) continue
        for (const f of readdirSync(dir)) {
          if (!f.endsWith('.md')) continue
          let content = ''
          try {
            content = readFileSync(join(dir, f), 'utf8')
          } catch {
            continue
          }
          const hay = (f + '\n' + content).toLowerCase()
          const score = terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0)
          if (score === 0) continue
          const lower = content.toLowerCase()
          let idx = -1
          for (const t of terms) {
            idx = lower.indexOf(t)
            if (idx !== -1) break
          }
          const snippet = idx === -1 ? content.replace(/\s+/gu, ' ').slice(0, 80) : content.slice(Math.max(0, idx - 40), idx + 60).replace(/\s+/gu, ' ')
          hits.push({ name: f, snippet: '…' + snippet + '…', score })
        }
      }
      hits.sort((a, b) => b.score - a.score)
      return hits.slice(0, 8).map(({ name, snippet }) => ({ name, snippet }))
    },
    async readMaterial(name) {
      if (/[\\/]|\.\./u.test(name)) return null
      const dirs = [join(deps.config.mobsidianRoot, '_raw', 'wechat'), join(deps.config.mobsidianRoot, 'GitHub项目')]
      for (const dir of dirs) {
        const p = join(dir, name)
        if (!existsSync(p)) continue
        const raw = readFileSync(p, 'utf8')
        const fmEnd = raw.indexOf('---', 4)
        const body = fmEnd === -1 ? raw : raw.slice(raw.indexOf('\n', fmEnd) + 1)
        return { name, body: body.replace(/## 元数据[\s\S]*$/u, '').trim() }
      }
      return null
    },
    async answerQuery(text) {
      await safeReply('🔍 ' + text)
      log(`agent 查询回答（${text.length}字）：${text.slice(0, 80)}`)
      return { ok: true, detail: '已回答' }
    },
    async listKbFolders() {
      const map = await ensureKbMap(deps.config.mobsidianRoot, deps.dataDir, deps.llm)
      return map.folders
    },
    async fileMaterial(folder, title, summary) {
      const map = await ensureKbMap(deps.config.mobsidianRoot, deps.dataDir, deps.llm)
      const valid = map.folders.some((x) => x.folder === folder) || folder === deps.config.kb.inboxDir
      if (!valid) {
        return { ok: false, detail: `目录不存在：${folder}。可用：${map.folders.map((f) => f.folder).join('、')}；无合适分类用「${deps.config.kb.inboxDir}」` }
      }
      writeMaterialToDir(
        join(deps.config.mobsidianRoot, folder),
        {
          dateStr,
          title,
          tags: ['wechat', folder],
          summary: summary || title,
          entityType: 'concept',
          contentType: 'note',
          status: 'pending',
          sources: [`wechat://${r.msg_id}`],
          body: sanitize(rawText).text,
          metaLines: metaLines(r, t0, r.attempts),
          createdIso: new Date().toISOString(),
        },
      )
      deps.queue.markState(r.msg_id, r.type, 'done')
      await safeReply(`✅ 已收录 → ${folder}/\n📄 ${title}`)
      return { ok: true, detail: `已写入 ${folder}/` }
    },
  })

  /** 补摘要（E6 豁免通道）：对 summary 为空的本服务文件重跑分类并回写 summary 字段。 */
  const retrySummaries = async (): Promise<void> => {
    while (summaryRetryPaths.length > 0) {
      const filePath = summaryRetryPaths[0]
      if (!filePath) break
      try {
        const raw = readFileSync(filePath, 'utf8')
        const bodyEnd = raw.indexOf('## 元数据')
        const body = bodyEnd === -1 ? raw : raw.slice(0, bodyEnd)
        const cls = await classifyContent(deps.llm, body)
        rewriteSummary(filePath, cls.summary.slice(0, 60))
        summaryRetryPaths.shift()
      } catch {
        break // LLM 仍不可用：下个 tick 再试
      }
    }
  }

  const tick = async (): Promise<void> => {
    if (busy) return
    busy = true
    try {
      for (const record of deps.queue.queuedRecords()) {
        if (deps.queue.isProcessed(record.msg_id)) continue
        await processRecord(record)
      }
      // 图片批量完成汇总：队列中图片清空时合并一条（防逐张刷屏）
      if (imageDoneSummaries.length > 0 && !deps.queue.queuedRecords().some((r) => r.type === 'image')) {
        const lines = imageDoneSummaries.splice(0).map((s) => `· ${s}`)
        await safeReply(`✅ ${lines.length} 张图片处理完成：\n${lines.join('\n')}`)
      }
      await retrySummaries()
    } catch (err) {
      log(`消费循环异常：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      busy = false
    }
  }

  const timer = setInterval(() => void tick(), 5000)
  timer.unref()
  void tick()
  return () => clearInterval(timer)
}

function metaLines(r: QueueRecord, t0: number, attempts: number, sanitizeHits?: number): string[] {
  const lines = [
    `发送时间：${r.created_at}`,
    `消息类型：${r.type}`,
    `处理耗时：${Math.round((Date.now() - t0) / 1000)}s`,
    `重试次数：${attempts}`,
  ]
  if (sanitizeHits !== undefined) lines.push(`脱敏命中：${sanitizeHits}`)
  return lines
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return '未知来源'
  }
}

/** 速记标题：首行前 20 字（规格 §6.1 E1）。 */
function cleanNoteTitle(text: string): string {
  return text.split('\n')[0]?.trim().slice(0, 20) ?? ''
}

export function inboxPath(dataDir: string, msgId: string, ext: string): string {
  return join(dataDir, 'inbox', `${msgId}.${ext}`)
}
