import type { QueueStats } from './queue.js'

/** `帮助` 指令回复（规格 §4 指令流程；M3 增 `同步`）。 */
export function buildHelpReply(): string {
  return [
    '鲸吞 · 微信素材收集机器人',
    '直接发内容即可收录：',
    '· 链接 → 提取正文入库（英文自动翻译）',
    '· 图片 → OCR 提取入库',
    '· 文字 → 速记入库',
    '发「同步」立即整理素材为知识库页面',
    '发「状态」查看服务运行情况',
  ].join('\n')
}

/** `状态` 指令回复（规格 A-3：积压/今日已收录/管线/在线 四项；管线行 M3 起由调度器提供）。 */
export function buildStatusReply(stats: QueueStats, online: boolean, pipelineLine = '管线：本期未接'): string {
  return [
    `积压 ${stats.backlog} 条`,
    `今日已收录 ${stats.todayDone} 条`,
    pipelineLine,
    `在线：${online ? '是' : '否'}`,
  ].join('\n')
}
