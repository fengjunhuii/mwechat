import { describe, expect, it } from 'vitest'
import { CONSOLE_PAGE_HTML } from '../src/console-page.js'

// 控制台单文件页静态不变量（规格 05-spec-console §3.1 C-12/C-13、§4、A-14）。
// 这些断言锁的是 served 字节本身——渲染纪律（textContent/无 innerHTML）与流程元素必须直接可查。

const HTML = CONSOLE_PAGE_HTML

describe('控制台页 C-12：结构与防 XSS', () => {
  it('四页签导航齐备（概览/设置/素材/日志）', () => {
    expect(HTML).toContain('data-tab="overview"')
    expect(HTML).toContain('data-tab="settings"')
    expect(HTML).toContain('data-tab="materials"')
    expect(HTML).toContain('data-tab="logs"')
    for (const label of ['概览', '设置', '素材', '日志']) {
      expect(HTML).toContain(`>${label}</button>`)
    }
  })

  it('浅色编辑风主题锚（color-scheme light + 纸底变量；2026-12-09 用户拍板改版参考 book.oiloil.org）', () => {
    expect(HTML).toContain('<meta name="color-scheme" content="light">')
    expect(HTML).toContain('--bg:#f7f4ee')
    expect(HTML).toContain('background:var(--bg)')
    expect(HTML).toContain('class="eyebrow"')
  })

  it('外部内容一律 textContent：全页无 innerHTML/insertAdjacentHTML/document.write/eval', () => {
    expect(HTML).not.toMatch(/\.innerHTML\b/u)
    expect(HTML).not.toMatch(/\binsertAdjacentHTML\b/u)
    expect(HTML).not.toMatch(/\bdocument\.write\b/u)
    expect(HTML).not.toMatch(/\beval\s*\(/u)
  })

  it('动态渲染确实使用 textContent（非仅静态标签）', () => {
    const uses = HTML.match(/\.textContent/gu) ?? []
    expect(uses.length).toBeGreaterThanOrEqual(10)
  })

  it('10s 自动刷新且可关（REFRESH_MS=10000 + auto-refresh 开关）', () => {
    expect(HTML).toContain('var REFRESH_MS = 10000')
    expect(HTML).toContain('id="auto-refresh"')
    expect(HTML).toContain('AUTO_KEY')
  })

  it('token 流程：密码型输入 + localStorage 存取 + Bearer 头（§4-1）', () => {
    expect(HTML).toContain('id="token-input" type="password"')
    expect(HTML).toContain("TOKEN_KEY = 'wekb.token'")
    expect(HTML).toContain("localStorage.getItem(key)")
    expect(HTML).toContain("'Bearer ' + currentToken()")
    expect(HTML).toContain('data/console-token')
  })

  it('重启流程：X-Confirm 头 + 5s 重连轮询 + 规格横幅文案（§4-4）', () => {
    expect(HTML).toContain("'X-Confirm': 'restart'")
    expect(HTML).toContain('var RECONNECT_MS = 5000')
    expect(HTML).toContain('服务重启中，watchdog 拉起中（最长 5 分钟）')
    expect(HTML).toContain('确认重启？再点一次执行')
  })

  it('只调用契约内端点（API 字面量全集 = 白名单）', () => {
    const literals = HTML.match(/'\/api\/[^']*'/gu) ?? []
    const whitelist = new Set([
      "'/api/status'",
      "'/api/config'",
      "'/api/llm/test'",
      "'/api/materials'",
      "'/api/service/restart'",
      "'/api/ingest/now'",
    ])
    const dynamic = new Set(["'/api/materials/'", "'/api/logs/'"])
    for (const raw of literals) {
      expect(whitelist.has(raw) || dynamic.has(raw)).toBe(true)
    }
    // 每个白名单端点都被页面实际调用
    for (const ep of ['/api/status', '/api/config', '/api/llm/test', '/api/materials', '/api/service/restart', '/api/ingest/now']) {
      expect(HTML).toContain(`'${ep}'`)
    }
    expect(HTML).toContain("'/api/materials/'")
    expect(HTML).toContain("'/api/logs/'")
  })

  it('A-14 前提：页面为纯静态模板串（不含服务端注入插值）', () => {
    expect(HTML).not.toMatch(/\$\{/u)
    expect(HTML).not.toContain('`')
  })
})

describe('控制台表单 C-13', () => {
  it('API Key password 型 + 已配置态占位', () => {
    expect(HTML).toContain('id="cfg-llm-api-key" type="password"')
    expect(HTML).toContain('已配置（输入新值可更换）')
    expect(HTML).toContain("configured ? '已配置（输入新值可更换）' : '未配置'")
  })

  it('测试连接 / 恢复默认 / 保存按钮在位', () => {
    expect(HTML).toContain('id="btn-test">测试连接</button>')
    expect(HTML).toContain('id="btn-defaults">恢复默认</button>')
    expect(HTML).toContain('id="btn-save">保存</button>')
    expect(HTML).toContain('已回填内置默认值（尚未保存，点击「保存」写入）')
  })

  it('保存批量应答逐项展示：已生效/需重启/已忽略/错误', () => {
    expect(HTML).toContain("'已生效'")
    expect(HTML).toContain("'需重启'")
    expect(HTML).toContain("'已忽略'")
    expect(HTML).toContain('renderResults')
  })

  it('批量 400 时按「整体不落盘」渲染：通过键不得标已生效（服务端 400=零写入）', () => {
    expect(HTML).toContain('renderResults(r.body && r.body.results, true)')
    expect(HTML).toContain('renderResults(r.body && r.body.results, false)')
    expect(HTML).toContain("'未写入（任一键校验失败，整体不落盘）'")
    // batchOk 分支必须先于 written 判定，防止 400 响应里的 written:true 标记漏成「已生效」
    const branch400 = HTML.indexOf("!batchOk) row.appendChild(el('span', 'err', '未写入（任一键校验失败，整体不落盘）')")
    const branchHot = HTML.indexOf("r.written && r.hot")
    expect(branch400).toBeGreaterThan(-1)
    expect(branchHot).toBeGreaterThan(branch400)
  })

  it('保存非 200/400 失败与登出时清空旧批量结果行（防上次「已生效」贴着本次失败消息误导）', () => {
    expect(HTML).toContain('function clearResults()')
    // 调用面：renderResults 复用 1 + saveConfig 5xx 分支 1 + 网络失败 catch 1 + onUnauthorized 1
    const uses = HTML.match(/clearResults\(\);/gu) ?? []
    expect(uses.length).toBeGreaterThanOrEqual(4)
    const idxCatch = HTML.indexOf(".catch(function () { clearResults(); setMsg('cfg-msg', networkError(), 'err'); })")
    const idxUnauthorized = HTML.indexOf('clearResults();\n  if (restartTimer)')
    expect(idxCatch).toBeGreaterThan(-1)
    expect(idxUnauthorized).toBeGreaterThan(-1)
  })

  it('恢复默认→保存路径：LLM 三串留空=不改（跳过发送，服务端拒空串）', () => {
    expect(HTML).toContain("if (v === '') continue;")
    expect(HTML).toContain('留空不改：API Key 与 LLM')
  })

  it('恢复默认内置表与 config.ts 默认一致（锚点抽查）', () => {
    expect(HTML).toContain("'dedup.window_days': 30")
    expect(HTML).toContain("'limits.image_max_mb': 20")
    expect(HTML).toContain("'limits.ocr_min_chars': 10")
    expect(HTML).toContain("'limits.body_min_chars': 200")
    expect(HTML).toContain("'limits.fetch_timeout_s': 20")
    expect(HTML).toContain("'retry.backoff_seconds': [10, 60, 300]")
    expect(HTML).toContain("'translate.enabled': true")
    expect(HTML).toContain("'schedule.ingest_cron': '0 22 * * *'")
    expect(HTML).toContain('全队列消化模式')
  })
})
