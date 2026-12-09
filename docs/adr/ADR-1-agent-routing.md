# ADR-1：消息处理引入 agent 路由循环（方案 B · 自研零依赖）

状态：已确认 · 日期：2026-12-09 · 决策人：用户
评审记录：docs/adr/reviews/ADR-1-review-record.md（三角色：R1 红队 / R2 架构 / R3 交付成本）

## 一句话决策

收到的消息在消费入口先经过一轮**受限 agent 循环**（LLM + 固定工具表，最多 5 步）决定怎么处理；
不引入 langchain/langgraph 等框架（方案 C 三票否决）；现有硬编码路由整体保留为降级兜底。

## 背景

用户期望对收到的消息做一轮 agent 路由处理（让 LLM 决定每条消息走哪条处理路径，而非现在的正则三分支），
并质疑 langchain/langgraph 是否过重。按 aligning-solution 管线出三方案并经专家团评审：

| 方案 | 评审结论 | 一句话 |
|------|---------|--------|
| A 提示词路由器（单次 LLM 分发） | 修订后可用 | 最稳但每条消息只做一次路由决策，无复合动作能力 |
| **B 自研轻量 agent 循环（tool-calling）** | **修订后有条件成立（本 ADR 选定）** | 真 agent 能力，零新依赖；须满足红线级设计前提 |
| C LangGraph.js | 三票否决 | 双计数/双状态源/双编排器三个架构冲突 + 依赖方差，对单人百条量级过度设计 |

## 决策

**采用方案 B**（用户拍板；偏离评审排序的"A 先行"，依据：B 的工具分发台阶与 A 同构、
tool-calling 经 magpie 已实测通过——muse 3.7s / glm-5.4 6.7s，用户直接要 agent 能力）。
评审提出的全部红线约束**不是选项，是本方案的成立前提**：

1. **廉价判定先行**：去重命中、媒体主机、正则 URL、图片直通不进 agent（consumer.ts:88-121 现机制原位保留）
2. **单一 commit 原子工具**：写盘 + seen + markState done 必须在一个工具内原子完成，
   禁止 agent 分步调用 reply/seen.add/markState（R2：防「已标 seen 未落盘」撞去重）
3. **回执模板枚举**：reply 工具只允许既有固定模板选择，不允许自由文本（R2：保 PRD 5.3 回执纪律）
4. **循环护栏**：max_steps=5、每步超时、步数耗尽/异常时**无状态回落**硬编码旧路由（E6 精神，循环内不自重试）
5. **宁存勿丢**：junk 只能归档带标签落盘，任何分支不得丢弃消息
6. **计数一致**：agent 的 LLM 调用必须走 llm.ts chat()（保 C-4 计数与控制台指标）
7. **队列安全**：agent 循环在单消费者 tick 内有总时长上限，超时即降级，防图片批量卡死（R1）

## 设计参照

`mga2trader/ga2/core/loop.py`（五阶段打磨的 ReAct 循环）：台阶 1 采纳其 NoToolPolicy 结构化三态裁决
（解验证门 2 终止语义）、P62 卡死签名检测、P69 时间预算三件套（红线 7 的优雅实现）、
同轮工具调用去重（防重复落盘，红线 2 的补充保障）、工具异常结构化回喂、结果 head+tail 截断、
显式 ToolRegistry。不采纳其并行工具执行（破坏单消费者串行与 commit 原子性）与记忆/plan/插件层（过度设计）。

## 未验点与验证门

| 未验点 | 验证方法 | 验证时机 |
|--------|---------|---------|
| muse 长文路由/工具选择准确率 | inbox 历史素材抽样 20 条离线评测，≥95% 正确分发 | 工具循环接线前 |
| content 与 tool_calls 同发的终止语义 | 单测覆盖三态（纯 content / 纯 tool_calls / 双发） | 循环合入前 |
| commit 原子工具事务性 | 单测：中途失败不产生半截态、可安全重试 | 工具合入前 |
| 多步循环队列阻塞 | 单测：最坏步数耗尽回落耗时 < 60s/条 | 循环合入前 |
| 调用量 3-11 次/条（日峰值可达 muse 免费档 55%） | llm_calls_today 阈值日志 + 洪泛日观察，超顶回落 glm-5.4 | 上线后首个洪泛日 |

## 后果与影响

- 新增 `src/agent/` 模块（循环 + 工具注册表），接线点 consumer.ts 入口；不新增 npm 依赖
- 既有 REST 契约（api_contract.md）不受影响；微信侧指令流（gateway 直处理不入队）不受影响
- 蓝图修订：mobsidian 规格 03-spec-mvp.md §4 步骤4（类型路由 → agent 循环 + 旧路由降级兜底），与本 ADR 同批
- 开发大纲新增行 7（中途立项）；W1 行 1-6 已全追认，本工作不污染其验收范围
- 运行成本：每条消息 LLM 调用 2-4 次 → 3-11 次；免费额度可承（评审 R3 测算），已列验证门监控

## 落地进展

| 台阶 | 内容 | 状态 |
|------|------|------|
| 0 | harness 更新：ADR-1 落盘 + 规格修订 + 大纲行 7 + 状态层同步 | ✅ 2026-12-09 |
| 1 | agent 循环核心：工具表（ingest_url / save_note / archive_junk / check_seen / send_reply）+ 原子 commit + 护栏 + 单测（src/agent/ + llm.ts chatTools 通道；gate 183/183 含 15 项新测：终止语义三态/同轮去重/卡死降级/deadline/零副作用断言） | ✅ 2026-12-09 |
| 2 | 离线评测（验证门 1）通过后接线 consumer + config 开关 | ✅ 2026-12-09：评测 20/20 有效决策 100%（0 LLM 错误；系统提示收紧「判断不了→save_note 保守方向」后边界文本路由一致）；scripts/agent-eval.ts 可复跑；consumer.ts 接线（agentFlowsFor 适配器：saveNote 复用速记流程/archiveJunk 归档落盘/checkSeen 只读/sendReply 模板）+ config agent.enabled 开关（默认关）+ 已构建部署 |
| 3 | 洪泛日观测 + 调用量监控（验证门 5） | 监控已实现（llm.ts 阈值日志 300/600/850 + 单测）；agent.enabled 已开启（2026-12-09）；端到端自测试通过（速记→save_note 1步 commit 全 frontmatter 落盘 / 闲聊→archive_junk 归档带原因，队列 done，bot.log 路由行可观测）；洪泛日观察随生产运行持续 |
