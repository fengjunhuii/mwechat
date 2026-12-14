# 规格：鲸吞 Web 控制台（W1）

状态：**已确认 · 日期：2026-12-09**（确认依据：用户无人值守指令「全流程自动化驱动开发，我去休息了，不需要问我问题，完成需求的开发和测试」——范围/验收按本文执行，T1 按「dist 运行形态」建议定案）

> **验收执行回填（行 6，2026-12-09）**：自动化轨 A-1~A-16 全过——`scripts/accept-w1.mjs` 沙箱真服务形态 25 断言 25 PASS / 0 FAIL（含 A-13 真 watchdog 拉起、A-16 真 6178 绑定；变异三连 留档 evidence-phase-06）；A-7 以 mock 上游执行（运行预算 0），真实上游从未实测（行 4/行 6 均 mock 形态），留人首验。人工轨 M-1~M-6 待本人自验。详见 `docs/phases/phase_06_acceptance.md`。本回填仅记录验收执行状态，不改动任何需求与验收标准。

上游：[04-prd-v2-full.md](./04-prd-v2-full.md) §3.3/§4.3/§5.3/§6.2/§7.2（已确认）· [03-spec-mvp.md](./03-spec-mvp.md)（M1+M2 规格，仍有效）
本文是实现唯一依据；与 PRD 冲突以本文为准（偏差记入第 8 节）。

---

## 1. 背景与业务目标

G4（PRD §1.2）：服务运行可观测、核心配置可管理——当前改配置需手编辑 YAML+清锁+重启五步手工操作，运行状态黑盒。W1 交付本机 Web 控制台：四页面（概览/设置/素材/日志）+ REST API，浏览器完成全部管理与观测。

成功标准：§7 验收 WA-1~WA-14 全过；改 LLM 配置从「五步手工」变为「控制台表单保存」。

## 2. 用户与使用场景

单一用户（本人），本机浏览器访问 `http://127.0.0.1:6178`：

- 场景 A：换 LLM Provider——设置页改 base_url/model/key → 测试连接 → 保存 → 重启生效
- 场景 B：日常巡检——打开概览页看健康/积压/管线状态
- 场景 C：调优阈值——改去重窗口/OCR 阈值 → 热生效
- 场景 D：排查问题——日志页看 bot.log 尾部

## 3. 功能范围与非目标

### 3.1 范围

| # | 功能 | 细节 |
|---|---|---|
| C-1 | HTTP 服务 | node:http 内嵌主进程；仅绑定 `127.0.0.1:6178`；端口占用 → 启动失败，日志报 `EADDRINUSE` 并退出（不自动换端口） |
| C-2 | 鉴权 | `GET /` 公开返回静态页；其余 `/api/*` 全部校验 `Authorization: Bearer <token>`；token=`crypto.randomBytes(32).toString('hex')`（64 字符），首启生成写 `data/console-token`（权限 0600，不入 git）；显式禁止 cookie/查询参数鉴权 |
| C-3 | 概览数据 | GET /api/status：心跳秒龄/运行时长/在线/队列积压/今日收录/素材总数/管线状态行（复用 scheduler.statusLine()）/绑定账号脱敏（前 8 字符+***）/今日 LLM 调用次数；行 11 起另含 `paths` 路径清单对象（字段表见 06-spec-exe-packaging §4，概览页「路径」卡片渲染） |
| C-4 | LLM 调用计数 | llm.ts chatText/chatVision 每次成功调用计数+1（内存，按本地日期归属）；跨日重置；**进程重启归零**（明示不持久化） |
| C-5 | 配置读写 | GET /api/config（api_key 脱敏为 configured:true/false）/ PUT /api/config 部分更新（键值校验后写盘：config.yaml **临时文件+rename 原子写** round-trip 保留注释；WEKB_LLM_API_KEY 写 .env） |
| C-6 | 热加载边界 | **热生效**：dedup.window_days / limits.* / translate.enabled / retry.backoff_seconds / schedule.ingest_cron / schedule.scope / schedule.heartbeat；**需重启**：llm.base_url / llm.api_key（.env）/ llm.text_model / llm.vision_model / mobsidian_root / gateway 绑定端口。PUT 响应逐键返回 `hot: true/false` |
| C-7 | LLM 测试连接 | POST /api/llm/test：用**当前已保存**配置发 1 次最小调用（max_tokens=8，提示「回复 OK」），60s 超时；响应含延迟 ms 与模型名；错误信息**过滤 Authorization 头与 key 字符串** |
| C-8 | 素材列表/详情 | GET /api/materials（文件名/status/content_type/created/字节数）/ GET /api/materials/:name（frontmatter YAML 文本 + 正文前 2000 字符）；name 校验：不得含 `/\..` 序列且必须存在于列表 |
| C-9 | 日志尾部 | GET /api/logs/:name：name ∈ {bot, watchdog, ingest-last} 白名单映射 logs/<name>.log；返回尾部 200 行；文件不存在返回 `{lines: []}` |
| C-10 | 危险操作 | POST /api/service/restart：需 `X-Confirm: restart` 头；响应 202 后 1 秒走优雅停机（gateway.stop→scheduler.stop→heartbeat→锁释放→exit 0），watchdog ≤5 分钟拉起 dist |
| C-11 | 触发管线 | POST /api/ingest/now：等价 `同步` 指令；运行中返回 409 |
| C-12 | 前端单文件页 | 深色主题/四页签导航/10s 自动刷新概览（可关）/全部外部内容 textContent 渲染（禁 innerHTML） |
| C-13 | 前端表单 | API Key 输入框 password 型+「已配置」态显示；测试连接按钮；保存返回逐项「已生效/需重启」；恢复默认按钮（按内置默认表回填表单，仍需保存） |

### 3.2 非目标（实现禁止顺手做）

1. 外网暴露 / HTTPS / 非 127.0.0.1 绑定
2. 多用户 / 用户体系 / 会话管理
3. 素材编辑、删除、重新处理按钮（只读列表+详情）
4. WebSocket / SSE 实时推送（10s 轮询）
5. 移动端适配（桌面浏览器优先，窄屏不专门适配）
6. 配置版本历史 / 回滚 UI
7. 白名单管理 UI（配置位 M4）
8. 微信侧任何改动（本期纯增量，微信子系统零改动）

**全景锚点**：落在 04-prd-v2 「W1 Web 控制台子系统」格内；非目标 1-8 均在 04-prd §3.1 P2/限制节有出处。

## 4. 业务流程

1. **首次访问**：浏览器开 127.0.0.1:6178 → GET / 返回页面（200，无 token 要求）→ 页面检测无存储 token → 显示 token 输入框 → 用户从 `data/console-token` 文件读取填入 → 页面存 localStorage → 后续请求带 Bearer
2. **带凭证启动**（已有 credentials.json）：服务启动 → 网关就绪 → 控制台 HTTP server 绑定 6178 → 概览可访问
3. **改配置**：设置页改字段 → 保存 → PUT /api/config → 服务端校验（§5.5）→ 原子写盘 → 更新进程内 config 对象（热字段）→ 响应逐键 hot 标记 → 前端逐项显示
4. **改 LLM 配置**：保存 → 写盘 → 响应标「需重启」→ 用户点「重启服务」→ 202 → 优雅停机 → watchdog ≤5min 拉起 → 页面断连提示「服务重启中，watchdog 拉起中（最长 5 分钟）」并每 5s 探测 /api/status 恢复
5. **触发管线**：`同步` 指令或 POST /api/ingest/now → scheduler.ingestNow('手动') → 已触发通知（微信+控制台 409 语义同源）

## 5. 数据与接口要求

### 5.1 API 总表（全部 JSON；错误体统一 `{"error": "<人话>"}`）

| 方法 | 路径 | 成功响应 | 错误码 |
|---|---|---|---|
| GET | `/` | text/html 静态页 | — |
| GET | `/api/status` | `{online, uptime_s, heartbeat_age_s, backlog, today_done, materials_total, pipeline_line, bound_account_masked, llm_calls_today, watchdog, paths}` | 401 |
| GET | `/api/config` | `{config: <脱敏后全键>, hot_keys: [热生效键列表]}` | 401 |
| PUT | `/api/config` | `{results: [{key, written, hot, error?}]}` | 401 / 400 校验失败 |
| POST | `/api/llm/test` | `{ok, model, latency_ms}` | 401 / 502 上游失败（error 含原因，过滤 key） |
| GET | `/api/materials` | `{materials: [{name, status, content_type, created, bytes}]}` | 401 / 404 目录不存在 |
| GET | `/api/materials/:name` | `{name, frontmatter, body_preview}` | 401 / 404 不在列表 |
| GET | `/api/logs/:name` | `{name, lines: string[]}` | 401 / 404 非白名单 |
| POST | `/api/service/restart` | 202 `{message: '服务将在 1 秒后重启，watchdog ≤5 分钟拉起'}` | 401 / 403 缺 X-Confirm |
| POST | `/api/ingest/now` | 202 `{message: '已触发'}` | 401 / 409 运行中 |

### 5.2 config PUT 键校验（部分更新：只处理请求体出现的键）

| 键 | 类型 | 校验 |
|---|---|---|
| llm.base_url | string | https:// 开头 |
| llm.api_key | string | 非空时写 .env 的 WEKB_LLM_API_KEY（响应不含值）；空串/缺省=不改 |
| llm.text_model / vision_model | string | 非空 |
| dedup.window_days | int | 1–365 |
| limits.image_max_mb | int | 1–100 |
| limits.ocr_min_chars | int | 0–1000 |
| limits.body_min_chars | int | 0–10000 |
| limits.fetch_timeout_s | int | 5–120 |
| retry.backoff_seconds | int[3] | 每个 1–600 |
| translate.enabled | bool | — |
| schedule.ingest_cron | string | 五字段形态（分 时 * * *，分钟 0-59/小时 0-23） |
| schedule.scope | string | ≤200 字符 |

未知键：忽略并在 results 里标 `ignored`。

### 5.3 脱敏规则

GET /api/config 响应中 `llm.api_key` 恒为 `{configured: bool}`（布尔对象，非字符串）；`.env` 文件内容任何 API 不可读；日志（含控制台 API 错误信息）过滤 `Bearer ` 后内容与 `sk-` 前缀串。

## 6. 边界情况

| # | 场景 | 行为 |
|---|---|---|
| B1 | config.yaml 被外部改坏（非法 YAML） | 服务启动失败退出（既有行为）；运行中改坏（仅控制台写入不会发生）→ GET /api/config 返回上次内存态，日志告警 |
| B2 | 两 tab 并发 PUT | 后写覆盖前写（单用户明示接受）；不做字段级合并 |
| B3 | 素材目录为空 | GET /api/materials 返回 `{materials: []}`；详情接口对不存在 name 返 404 |
| B4 | 日志文件不存在 | `{lines: []}`（不 500） |
| B5 | 端口 6178 被其他程序占用 | 启动失败：日志 `EADDRINUSE` 并 exit 1（不换端口） |
| B6 | token 文件被删 | 服务重启时重新生成（新 token）；运行中被删不影响已发请求 |
| B7 | PUT 与消费循环并发 | 配置对象整体替换引用（单写者=API 线程，单读者=消费循环每 tick 取引用），无半截状态 |
| B8 | /api/materials/:name 含 `..` 或 `/` 或 `\` | 直接 404（不做路径解析） |

## 7. 验收标准（自动化断言 + 人工浏览器两轨）

**自动化轨（node 脚本对 127.0.0.1:6178 发真实请求，逐条断言）：**

| # | 操作 | 期望 |
|---|---|---|
| A-1 | 无 token GET /api/status | 401 |
| A-2 | 错 token GET /api/status | 401 |
| A-3 | 正确 Bearer GET /api/status | 200；含 backlog/today_done/pipeline_line/llm_calls_today 字段 |
| A-4 | GET /api/config | 200；api_key 字段为 `{configured:true}` 且全文无 sk- 前缀串 |
| A-5 | PUT /api/config 改 dedup.window_days=45 | 200 results.written=true hot=true；GET 回读 45 |
| A-6 | PUT /api/config 改 dedup.window_days=999 | 400，error 含范围说明 |
| A-7 | POST /api/llm/test（.env 有 Key） | 200 ok=true 含 latency_ms |
| A-8 | GET /api/materials | 200；数组含 `2026-12-08-Building effective agents.md` |
| A-9 | GET /api/logs/bot | 200 lines 数组非空且为尾部（≤200 行） |
| A-10 | GET /api/logs/evil（非白名单） | 404 |
| A-11 | GET /api/logs/..%2F..%2Fconfig.yaml | 404 |
| A-12 | POST /api/service/restart 无 X-Confirm | 403 |
| A-13 | 带 X-Confirm: restart | 202；≤5 分钟内 GET /api/status 恢复 200（watchdog 拉起） |
| A-14 | GET /（无 token） | 200 text/html；响应体中不出现 console-token 文件内容 |
| A-15 | PUT /api/config 后立即 GET /api/config | 回读值等于写入值（原子写无半截态） |
| A-16 | 外网模拟：从局域网另一接口 IP 访问 6178 | 连接失败（仅 127.0.0.1 绑定；验证方式=netstat 显示 127.0.0.1:6178 LISTENING 而非 0.0.0.0） |

**浏览器人工轨（本人执行，六步内）：**

| # | 步骤 | 读数 |
|---|---|---|
| M-1 | 打开 127.0.0.1:6178 | 出现 token 输入框 |
| M-2 | 从 data/console-token 复制填入 | 进入概览页，四卡有数据 |
| M-3 | 点「触发同步」 | 收到微信已触发通知 |
| M-4 | 设置页改模型保存 | 逐项显示「需重启」 |
| M-5 | 素材页点开一条素材 | frontmatter+正文预览可见 |
| M-6 | 日志页 | bot.log 尾部可见 |

## 8. 已确定 / 待确认

**已确定**（决策人与依据）：

| 决策 | 依据 |
|---|---|
| 端口 6178 固定；占用即失败不换口 | PRD §4.3 建议值转正（用户确认 PRD v2.0 视为接受） |
| 鉴权：GET / 公开、/api/* 仅 Bearer、禁 cookie | PRD v2.0 §4.3 评审修订版 |
| token 不打日志；用户自行从 data/console-token 读取 | 密钥不进日志红线 |
| LLM 调用计数不持久化（重启归零） | 简化取舍，个人工具明示 |
| 控制台仅本机，不做外网暴露/HTTPS | PRD §8.2 明示限制 |
| llm.* 变更需重启（不做热加载） | PRD §4.3 热加载边界（消费侧持有 config 引用的实现约束） |

**待确认**（确认人=用户，确认后开工）：

| # | 事项 | 建议 |
|---|---|---|
| T1 | W1 期间服务以 `node dist/main.js` 运行（构建产物），开发迭代用 tsx 重启——确认接受 dist 为准的运行形态 | 推荐：是（与 watchdog 拉起路径一致） |
| T2 | vision_model 对大图的支持实测仍开放（M2 遗留，非 W1 阻塞） | M2 尾项随批处理观察 |

## 9. 遗留与承接

| 现象 | 期望 | 去处 |
|---|---|---|
| M4 尾项（补录指令/低信息量标注/周报统计/白名单生效） | 按 PRD §7.1 M4 定义 | M4 规格 |
| 语音/PDF/视频消息 | 官方接口已支持，bot 未接 | 后续规格 |
| A-5 断网重连模拟 | 需断整机网络，暂缓 | 仅记录 |
| W1 实现/评审新盲区 | 记入本表 | 本文件修订 |
| W1 自动化轨验收执行结果（A-1~A-16 全过 + 沙箱形态边界声明） | 结果可追溯 | docs/phases/phase_06_acceptance.md（行 6，2026-12-09） |
