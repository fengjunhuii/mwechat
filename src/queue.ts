import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export type QueueState = 'queued' | 'done' | 'failed' | 'deferred'
export type QueueType = 'url' | 'image' | 'text'

export interface QueueRecord {
  msg_id: string
  type: QueueType
  state: QueueState
  payload_path?: string
  attempts: number
  next_retry_at?: string
  created_at: string
}

export interface QueueStats {
  backlog: number
  todayDone: number
}

export class MessageQueue {
  private readonly file: string

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true })
    this.file = join(dataDir, 'pending.jsonl')
  }

  /** 追加一条记录（jsonl 只追加；单消费者顺序处理，无并发写）。 */
  append(record: Omit<QueueRecord, 'attempts' | 'state' | 'created_at'> & Partial<Pick<QueueRecord, 'state' | 'attempts'>>): QueueRecord {
    const full: QueueRecord = {
      attempts: 0,
      state: 'queued',
      created_at: new Date().toISOString(),
      ...record,
    }
    appendFileSync(this.file, JSON.stringify(full) + '\n', 'utf8')
    return full
  }

  private readAll(): QueueRecord[] {
    if (!existsSync(this.file)) return []
    const lines = readFileSync(this.file, 'utf8').split('\n').filter((l) => l.trim().length > 0)
    const out: QueueRecord[] = []
    for (const line of lines) {
      try {
        out.push(JSON.parse(line) as QueueRecord)
      } catch {
        // 坏行跳过：队列文件只追加，损坏行不影响其余记录
      }
    }
    return out
  }

  /** 幂等判断（规格 §4 步骤3）：该 msg_id 已存在 done 记录 → true。 */
  isProcessed(msgId: string): boolean {
    return this.readAll().some((r) => r.msg_id === msgId && r.state === 'done')
  }

  /** 同 msg_id 的记录条数（验收 A-17 幂等断言用）。 */
  countByMsgId(msgId: string): number {
    return this.readAll().filter((r) => r.msg_id === msgId).length
  }

  stats(now = new Date()): QueueStats {
    // 按 msg_id 取最新状态（append-only 状态迁移：queued→done 同 id 两行，只认最后一行）
    const latest = new Map<string, QueueRecord>()
    for (const r of this.readAll()) latest.set(r.msg_id, r)
    const todayPrefix = now.toISOString().slice(0, 10)
    const records = [...latest.values()]
    return {
      backlog: records.filter((r) => r.state === 'queued' || r.state === 'deferred').length,
      todayDone: records.filter((r) => r.state === 'done' && r.created_at.slice(0, 10) === todayPrefix).length,
    }
  }

  /** 取该 msg_id 的最新记录（消费侧转状态用）。 */
  latestRecord(msgId: string): QueueRecord | undefined {
    let latest: QueueRecord | undefined
    for (const r of this.readAll()) if (r.msg_id === msgId) latest = r
    return latest
  }

  /** 追加同 msg_id 的状态迁移记录（append-only；attempts/next_retry_at 随迁移行更新）。 */
  markState(
    msgId: string,
    type: QueueType,
    state: QueueState,
    opts: { payloadPath?: string; attempts?: number; nextRetryAt?: string } = {},
  ): void {
    this.append({
      msg_id: msgId,
      type,
      state,
      payload_path: opts.payloadPath,
      attempts: opts.attempts,
      next_retry_at: opts.nextRetryAt,
    })
  }

  /** 当前待消费记录（最新状态=queued，或 deferred 且重试时间已到）。 */
  queuedRecords(now = new Date()): QueueRecord[] {
    const latest = new Map<string, QueueRecord>()
    for (const r of this.readAll()) latest.set(r.msg_id, r)
    return [...latest.values()].filter((r) => {
      if (r.state === 'queued') return true
      if (r.state === 'deferred' && r.next_retry_at) return new Date(r.next_retry_at).getTime() <= now.getTime()
      return false
    })
  }
}
