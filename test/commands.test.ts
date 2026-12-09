import { describe, expect, it } from 'vitest'
import { buildHelpReply, buildStatusReply } from '../src/commands.js'

describe('指令回复（规格 §4）', () => {
  it('帮助含三类收录入口与状态指令', () => {
    const reply = buildHelpReply()
    expect(reply).toContain('链接')
    expect(reply).toContain('图片')
    expect(reply).toContain('文字')
    expect(reply).toContain('状态')
  })

  it('状态四项齐全：积压/今日已收录/管线/在线（A-3）', () => {
    const reply = buildStatusReply({ backlog: 2, todayDone: 5 }, true)
    expect(reply).toContain('积压 2 条')
    expect(reply).toContain('今日已收录 5 条')
    expect(reply).toContain('管线：本期未接')
    expect(reply).toContain('在线：是')
  })

  it('离线时在线项为否', () => {
    expect(buildStatusReply({ backlog: 0, todayDone: 0 }, false)).toContain('在线：否')
  })
})
