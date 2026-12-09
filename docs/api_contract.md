# API 契约 · 鲸吞控制台（W1 REST 面）

> 状态基线：2026-12-09（W1 行 4 建立）。唯一上游依据：docs/specs/05-spec-console.md（已确认）§5/§6；冲突以规格为准。
> 本文覆盖控制台 REST 面（项目首个 REST 面；微信侧指令不走 HTTP，不在本表）。
> 全部响应 JSON（除 GET / 为 text/html）；错误体统一 `{"error": "<人话>"}`；鉴权失败同为该形态。

## 1. 端点总表

| # | 方法 | 路径 | 状态 | 鉴权 | 成功响应 | 错误码 |
|---|---|---|---|---|---|---|
| 1 | GET | `/` | 已实现（占位页，行 5 换正式页） | 公开 | 200 text/html | — |
| 2 | GET | `/api/status` | 已实现 | Bearer | 200 概览数据 | 401 |
| 3 | GET | `/api/config` | 已实现 | Bearer | 200 脱敏全键 | 401 |
| 4 | PUT | `/api/config` | 已实现 | Bearer | 200 逐键结果 | 401 / 400 校验失败 |
| 5 | POST | `/api/llm/test` | 已实现 | Bearer | 200 连接结果 | 401 / 502 上游失败 |
| 6 | GET | `/api/materials` | 已实现 | Bearer | 200 素材列表 | 401 / 404 目录不存在 |
| 7 | GET | `/api/materials/:name` | 已实现 | Bearer | 200 素材详情 | 401 / 404 不在列表 |
| 8 | GET | `/api/logs/:name` | 已实现 | Bearer | 200 日志尾部 | 401 / 404 非白名单 |
| 9 | POST | `/api/service/restart` | 已实现 | Bearer + X-Confirm | 202 | 401 / 403 缺 X-Confirm |
| 10 | POST | `/api/ingest/now` | 已实现 | Bearer | 202 | 401 / 409 运行中 |

## 2. 鉴权（全部 /api/*）

- 请求头 `Authorization: Bearer <token>`；token = 启动时确保存在的 `data/console-token`（64 字符 hex，`crypto.randomBytes(32)`；缺失则生成，临时文件+rename 原子写，chmod 0600 尽力而为）。**显式禁 cookie/查询参数鉴权**。
- 校验失败（缺头/格式错/不匹配）→ `401 {"error": "未授权：缺少或无效的 Bearer token"}`。校验用 timingSafeEqual。
- 鉴权先于路由：任何 /api/* 未带有效 token 一律 401（含未知路径）。
- token 不入日志；GET / 响应体不含 token 内容（A-14）。

## 3. 端点详述

### 3.1 GET /api/status → 200

```json
{
  "online": true,
  "uptime_s": 11520,
  "heartbeat_age_s": 8,
  "backlog": 0,
  "today_done": 6,
  "materials_total": 43,
  "pipeline_line": "管线：上次成功于 2026-12-08 22:00（定时）",
  "bound_account_masked": "ilinkus***",
  "llm_calls_today": 14,
  "watchdog": { "registered": true, "check_interval_s": 300, "heartbeat_stale_s": 180 }
}
```

- `online`：网关登录态（gateway.isOnline()）；`heartbeat_age_s`：data/heartbeat mtime 秒龄；`backlog`/`today_done`：queue.stats()；`materials_total`：`<mobsidian_root>/_raw/wechat/*.md` 计数（目录缺失=0）；`pipeline_line`：scheduler.statusLine()；`bound_account_masked`：data/credentials.json 的 user_id 前 8 字符+`***`（未绑定=null）；`llm_calls_today`：llm.ts 内存计数（本地日归属，跨日重置，重启归零）；`watchdog.registered`：查询计划任务 `WeKB-Watchdog`（60s 缓存）。

### 3.2 GET /api/config → 200

```json
{
  "config": {
    "mobsidian_root": "C:/your-knowledge-base",
    "schedule": { "ingest_cron": "0 22 * * *", "heartbeat": "09:00", "scope": "…" },
    "dedup": { "window_days": 30 },
    "translate": { "enabled": true },
    "limits": { "image_max_mb": 20, "ocr_min_chars": 10, "body_min_chars": 200, "fetch_timeout_s": 20 },
    "retry": { "backoff_seconds": [10, 60, 300] },
    "watchdog": { "check_interval_s": 300, "heartbeat_stale_s": 180 },
    "llm": { "base_url": "https://api.minimax.cn/v1", "api_key_env": "WEKB_LLM_API_KEY", "api_key": { "configured": true }, "text_model": "…", "vision_model": "…" },
    "sanitize": { "extra": [] }
  },
  "hot_keys": ["dedup.window_days", "limits.image_max_mb", "limits.ocr_min_chars", "limits.body_min_chars", "limits.fetch_timeout_s", "retry.backoff_seconds", "translate.enabled", "schedule.ingest_cron", "schedule.scope"]
}
```

- 返回**盘上新值**（PUT 后立即 GET 回读=写入值，A-15）；盘上 config.yaml 解析失败（B1）→ 回退上次内存态并日志告警。
- `llm.api_key` 恒为 `{configured: bool}`（布尔对象，非字符串）；`.env` 内容任何 API 不可读；全文无 sk- 前缀串（A-4）。
- 键形态与 PUT 键名一致（snake_case，前端表单直接映射）。

### 3.3 PUT /api/config → 200（部分更新）

- 请求体：`{"<键>": <值>, …}`，键名见 §4 表；只处理出现的键。
- 校验**全部键**：任一失败 → `400 {"error": "配置校验失败", "results": [{key, written: false, hot: false, error: "<原因>"}]}`，**不落盘**（PRD §5.3：校验失败逐字段报错不落盘）。
- 全部通过 → 原子写（config.yaml 临时文件+rename，yaml round-trip 保留注释；llm.api_key 值写 .env 的 WEKB_LLM_API_KEY，同样原子写）→ 热键更新进程内配置（整体替换引用）→ `200 {"results": [{key, written: true, hot: true|false}…]}`。
- 未知键：忽略，results 标 `{key, written: false, hot: false, ignored: true}`（不算失败，不影响其他键落盘）。
- `llm.api_key` 响应与 results 永不含 key 值。
- 响应示例：`{"results":[{"key":"dedup.window_days","written":true,"hot":true},{"key":"llm.base_url","written":true,"hot":false}]}`

### 3.4 POST /api/llm/test → 200

- 用**当前已保存**配置（盘上 config.yaml 的 llm.base_url/text_model + .env 的 key）发 1 次最小调用（max_tokens=8，提示「回复 OK」），60s 超时。
- 成功：`{"ok": true, "model": "<text_model>", "latency_ms": 812}`；失败：`502 {"error": "<原因>"}`——错误信息**过滤** `Authorization` 头内容、key 字符串、`sk-` 前缀串。
- 该调用**不**计入 llm_calls_today（计数只归 chatText/chatVision，规格 C-4）。

### 3.5 GET /api/materials → 200

`{"materials": [{"name": "2026-12-08-Building effective agents.md", "status": "pending", "content_type": "article", "created": "2026-12-08T22:00:00.000Z", "bytes": 4821}, …]}`

- 目录 `<mobsidian_root>/_raw/wechat/`（取自当前内存配置）；仅 `*.md`；按 created 倒序；frontmatter 解析失败的文件 status/content_type 为 null、created 为 null。
- 目录不存在 → `404 {"error": "素材目录不存在"}`；空目录 → `{"materials": []}`（B3）。

### 3.6 GET /api/materials/:name → 200

`{"name": "…md", "frontmatter": "<YAML 文本（--- 围栏内原文）>", "body_preview": "<正文前 2000 字符>"}`

- name 校验（B8）：含 `/`、`\` 或 `..` → 直接 404（不做路径解析）；且 name 必须存在于 §3.5 列表（只服务真实素材文件）。
- 不存在 → `404 {"error": "素材不存在"}`。

### 3.7 GET /api/logs/:name → 200

`{"name": "bot", "lines": ["…", "…"]}`——name ∈ {bot, watchdog, ingest-last} 白名单，映射 `logs/<name>.log` 尾部 ≤200 行（数组，最老在前）。
- 非白名单 → `404 {"error": "日志不存在"}`（A-10/A-11 的路径穿越形态同此）；文件不存在 → `{"name": …, "lines": []}`（B4，不 500）。

### 3.8 POST /api/service/restart → 202

- 需头 `X-Confirm: restart`，缺/错 → `403 {"error": "缺少确认头 X-Confirm: restart"}`（A-12）。
- 通过 → 立即 `202 {"message": "服务将在 1 秒后重启，watchdog ≤5 分钟拉起"}`；1 秒后走优雅停机（gateway.stop→scheduler.stop→heartbeat 停→锁释放→exit 0），watchdog ≤5 分钟拉起 dist/main.js。

### 3.9 POST /api/ingest/now → 202

- 管线空闲 → 立即 `202 {"message": "已触发"}`，后台调 scheduler.ingestNow('手动')（微信侧通知与 `同步` 指令同源）。
- 运行中 → `409 {"error": "管线正在运行中，请稍后再试"}`。

### 3.10 GET / → 200

- text/html; charset=utf-8 静态页；公开（无 token 要求）；响应体不含 token 文件内容（A-14）。行 4 交付占位页，行 5 换正式单文件页。

## 4. PUT 键校验表（§5.2 原文，唯一依据）

| 键 | 类型 | 校验 | 生效 |
|---|---|---|---|
| llm.base_url | string | https:// 开头 | 需重启 |
| llm.api_key | string | 非空时写 .env WEKB_LLM_API_KEY（响应不含值）；空串/缺省=不改 | 需重启 |
| llm.text_model | string | 非空 | 需重启 |
| llm.vision_model | string | 非空 | 需重启 |
| dedup.window_days | int | 1–365 | 热生效 |
| limits.image_max_mb | int | 1–100 | 热生效 |
| limits.ocr_min_chars | int | 0–1000 | 热生效 |
| limits.body_min_chars | int | 0–10000 | 热生效 |
| limits.fetch_timeout_s | int | 5–120 | 热生效 |
| retry.backoff_seconds | int[3] | 每个 1–600 | 热生效 |
| translate.enabled | bool | — | 热生效 |
| schedule.ingest_cron | string | 五字段形态（分 时 * * *，分钟 0-59/小时 0-23） | 热生效 |
| schedule.scope | string | ≤200 字符 | 热生效 |

- PUTable 键 = 本表（mobsidian_root / schedule.heartbeat / watchdog.* / sanitize.* / llm.api_key_env 不在本表 → 未知键处理）。C-6 热清单中的 schedule.heartbeat 不在 §5.2 PUT 表 → 本轮不可 PUT（保守取 §5.2 全集，记阶段笔记）。
- 热生效实现：写盘后重载盘上配置 → 冷键（mobsidian_root、llm.*）回填内存旧值 → 整体替换进程内配置引用（消费循环每 tick 取引用，B7 无半截态）；调度器经 updateSchedule() 热刷新 cron/scope。

## 5. 安全三问（逐端点）

| 端点 | 认证 | 授权 | 输入信任 |
|---|---|---|---|
| 全部 /api/* | Bearer token（timingSafeEqual；token 只在 data/console-token） | 单用户本机（127.0.0.1 绑定 + token 即全部授权） | 请求体/参数一律不可信：materials/logs name 白名单+路径序列拒绝；config 键值白名单校验；LLM test 错误过滤密钥 |
| GET / | 公开 | 页面无数据（数据全经 API） | 静态内容，无用户输入进响应（行 5 前端 textContent 渲染） |

## 6. 边界情况（规格 §6 摘录，实现按此）

B1 盘上 yaml 坏 → config 读盘回退内存态；B2 并发 PUT 后写覆盖前写；B3 素材目录空 → 空数组；B4 日志缺失 → 空行数组；B5 6178 被占 → 启动失败 exit 1；B6 token 被删 → 重启再生成；B7 配置整体替换引用；B8 路径序列 → 404。
