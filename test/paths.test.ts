import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { buildPathsPayload, resolveRepoRoot } from '../src/paths.js'

describe('resolveRepoRoot（规格 06 §2）', () => {
  it('exe 模式：数据根 = EXE 所在目录', () => {
    expect(resolveRepoRoot({ isSea: true, execPath: 'C:\\apps\\mwechat.exe', moduleDir: 'C:\\repo\\src' })).toBe('C:\\apps')
  })

  it('dev 模式：数据根 = 源码目录的上级（仓库根）', () => {
    expect(resolveRepoRoot({ isSea: false, execPath: 'C:\\Program Files\\nodejs\\node.exe', moduleDir: 'C:\\repo\\mwechat\\src' })).toBe('C:\\repo\\mwechat')
  })

  it('WEKB_REPO_ROOT 覆盖两种模式（测试 seam）', () => {
    expect(resolveRepoRoot({ isSea: true, execPath: 'C:\\apps\\mwechat.exe', moduleDir: 'C:\\repo\\src', envOverride: 'C:\\override' })).toBe('C:\\override')
    expect(resolveRepoRoot({ isSea: false, execPath: 'C:\\node\\node.exe', moduleDir: 'C:\\repo\\src', envOverride: 'C:\\override' })).toBe('C:\\override')
  })

  it('空字符串覆盖视为未设置', () => {
    expect(resolveRepoRoot({ isSea: true, execPath: 'C:\\apps\\mwechat.exe', moduleDir: 'C:\\repo\\src', envOverride: '' })).toBe('C:\\apps')
  })
})

describe('buildPathsPayload（规格 06 §4）', () => {
  it('exe 模式：含 exe_path，各路径派生自数据根', () => {
    const p = buildPathsPayload({ mode: 'exe', execPath: 'C:\\apps\\mwechat.exe', root: 'C:\\apps', mobsidianRoot: 'C:\\kb', port: 6178 })
    expect(p.mode).toBe('exe')
    expect(p.exe_path).toBe('C:\\apps\\mwechat.exe')
    expect(p.config).toBe(join('C:\\apps', 'config.yaml'))
    expect(p.env).toBe(join('C:\\apps', '.env'))
    expect(p.data).toBe(join('C:\\apps', 'data'))
    expect(p.logs).toBe(join('C:\\apps', 'logs'))
    expect(p.kb_root).toBe('C:\\kb')
    expect(p.console_url).toBe('http://127.0.0.1:6178')
  })

  it('dev 模式：不含 exe_path', () => {
    const p = buildPathsPayload({ mode: 'dev', execPath: 'C:\\node\\node.exe', root: 'C:\\repo', mobsidianRoot: 'C:\\kb', port: 6178 })
    expect(p.mode).toBe('dev')
    expect('exe_path' in p).toBe(false)
  })
})
