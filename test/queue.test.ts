import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageQueue } from '../src/queue.js'

let dir: string
let q: MessageQueue

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wekb-queue-'))
  q = new MessageQueue(dir)
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('MessageQueue', () => {
  it('append 后 stats.backlog 计入 queued', () => {
    q.append({ msg_id: 'm1', type: 'text' })
    expect(q.stats().backlog).toBe(1)
  })

  it('isProcessed：仅 done 状态算已处理（幂等依据，规格 §4 步骤3）', () => {
    q.append({ msg_id: 'm1', type: 'text' })
    expect(q.isProcessed('m1')).toBe(false)
    q.append({ msg_id: 'm1', type: 'text', state: 'done' })
    expect(q.isProcessed('m1')).toBe(true)
  })

  it('A-17 幂等断言：同 msg_id 重放两次，countByMsgId=2 但处理决策只走一次', () => {
    q.append({ msg_id: 'm1', type: 'text' })
    q.append({ msg_id: 'm1', type: 'text', state: 'done' })
    expect(q.countByMsgId('m1')).toBe(2)
    expect(q.isProcessed('m1')).toBe(true)
  })

  it('stats.todayDone 按 UTC 日期前缀统计 done 记录', () => {
    const today = new Date().toISOString().slice(0, 10)
    q.append({ msg_id: 'd1', type: 'url', state: 'done', created_at: `${today}T08:00:00.000Z` })
    q.append({ msg_id: 'd2', type: 'text', state: 'done', created_at: '2020-01-01T08:00:00.000Z' })
    q.append({ msg_id: 'd3', type: 'image', state: 'queued', created_at: `${today}T08:00:00.000Z` })
    const s = q.stats()
    expect(s.todayDone).toBe(1)
    expect(s.backlog).toBe(1)
  })

  it('坏行跳过不抛错（jsonl 只追加，损坏行不影响其余记录）', () => {
    q.append({ msg_id: 'ok', type: 'text' })
    appendFileSync(join(dir, 'pending.jsonl'), '{broken json\n', 'utf8')
    expect(q.stats().backlog).toBe(1)
  })
})
