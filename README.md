# 鲸吞 mwechat

微信素材收集机器人：把聊天里的**链接 / 图片 / 文字**自动提取、摘要、分类，直写进你的 **Obsidian 知识库**；反向还支持**检索问答**——问它一句，它去知识库里找答案回给你。

基于官方 ilink bot 接口（长轮询），单进程 Node/TypeScript，零框架依赖。

## 功能特性

- **意图 agent**：每条消息先判定意图——入库 / 查询 / 归档；查询走知识库检索并回答（`🔍` 前缀，≤500 字，检索不到明说、严禁编造）
- **KB 感知入库**：自动扫描你的知识库顶层目录生成「知识库地图」（LLM 描述每个分类的用途），入库时 agent 选最合适的分类目录直写；没有合适分类落「收件箱」兜底——**换任何人的知识库自动适配**
- **GitHub 项目月度合集**：项目截图自动识别（repo 地址/星数/语言/介绍），聚合进 `GitHub项目/YYYY-MM.md`，同仓库去重，不再一图一档
- **内容去重**：图片字节 / 文字正文 sha256 + 30 天窗口，重复发送直接拦截（图片去重在视觉调用之前，省 token）
- **三通道提取**：链接 → readability 正文抓取（付费墙/重试/英文自动翻译只存译文）；图片 → OCR + 视觉描述；文字 → 速记分析重组
- **定时消化 + watchdog**：每日定时结构化管线（超时强杀、失败微信通知）+ 计划任务守护拉起
- **本机控制台**：`http://127.0.0.1:6178` 四页签（概览/设置/素材/日志）三栏布局，Bearer 鉴权，配置热生效，素材列表点开即读

## 快速开始

```bash
npm install

# 1. 复制示例配置并修改（唯一必改项：知识库根目录）
cp config.example.yaml config.yaml   # Windows Git Bash 用 cp；cmd 用 copy

# 2. 填 LLM 密钥
cp .env.example .env                 # 编辑 WEKB_LLM_API_KEY

# 3. 联调（首次需微信扫码授权）
npm run dev

# 4. 生产形态
npm run build && npm run watchdog:install   # 计划任务每 5 分钟守护拉起

# 5. 打包单文件 EXE（可选，Windows）
npm run exe    # 产出 release/mwechat.exe（~106MB，Node 运行时+依赖内嵌，目标机免装 Node）
# 把 config.yaml（复制 config.example.yaml 改 mobsidian_root）与 .env 放 EXE 同目录，双击启动；
# data/ logs/ 自动生成；已在运行时再次双击 = 弹出控制台
```

> Node ≥ 22。`mobsidian_root` 是唯一必改项：改成你的知识库根目录，启动后自动适配其分类结构。

## 配置说明

| 配置 | 说明 |
|---|---|
| `mobsidian_root` | 知识库根目录（改后重启生效；源码零硬编码） |
| `llm.base_url / text_model / vision_model` | 任意 OpenAI 兼容端点；vision_model 需支持 `image_url` 输入 |
| `agent.enabled` | 意图 agent 路由 + KB 感知直写开关（关=全部按旧规则入 `_raw` 暂存层） |
| `kb.inbox_dir` | 无合适分类时的兜底目录（默认「收件箱」） |
| `dedup.window_days` | 内容哈希/URL 去重窗口 |
| `schedule.ingest_cron` | 每日消化管线时间（默认 22:00） |

完整键见 `config.example.yaml`；密钥只放 `.env`（不入库），控制台可视化改配置见「设置」页。

## 架构

```
微信(ilink 长轮询) → gateway → data/pending.jsonl 队列（msg_id 幂等）
  → agent 循环（≤5 步工具调用；意图判定 → KB 地图选目录 / 检索回答 / 归档）
  → 直写知识库分类目录（内容哈希去重前置）
  → 回执（入库模板化 / 查询 🔍 回答）
控制台 REST(127.0.0.1:6178) + watchdog(计划任务) 旁路守护
```

- 降级链：agent 异常/步数耗尽 → 零副作用回落旧硬编码路由（宁存勿丢）
- LLM：任意 OpenAI 兼容端点（文本+视觉各一模型）
- 决策记录见 [docs/adr](docs/adr)（agent 路由 / 查询意图 / KB 感知入库）

## 开发

```bash
npm run gate    # tsc --noEmit + vitest（提交前必跑）
npm test        # vitest
npm run dev     # 联调
```

设计决策（ADR）与产品规格见 `docs/`；提交遵循 Conventional Commits。

## License

[MIT](LICENSE)
