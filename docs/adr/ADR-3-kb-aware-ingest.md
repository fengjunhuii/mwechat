# ADR-3：KB 感知智能入库（直写知识库 + 内容哈希去重 + 交付路径适配）

状态：已确认 · 日期：2026-12-09 · 决策人：用户
背景触发：用户指出 _raw/wechat 三问题——①内容重复（实测 43 组 185 文件图片完全相同，占 90%）②内容散落 ③知识库路径不可设置（交付障碍）；并拍板方向：agent 结合实际知识库结构分类入库，先了解目标知识库。

## 一句话决策

素材处理成功后**直写知识库分类目录**（agent 依 KB 地图选目录，`_raw/wechat` 只留失败件与 URL 素材）；
入库前**内容哈希去重**（sha256 + 30 天窗）；知识库路径经 config.yaml 配置 + KB 地图自动适配他人知识库。

## 决策（用户拍板 2026-12-09）

1. **入库架构 = 方案甲（直写 KB）**：非 GitHub 图片与文字素材处理后写入 `<mobsidian_root>/<分类目录>/`；
   无合适分类 → 兜底目录「收件箱」（config `kb.inbox_dir`，默认收件箱）；不自动新建任意目录。
2. **KB 地图**：扫描顶层目录（排除 `_raw/assets/.obsidian/scripts/node_modules`/点开头）→ 每目录抽样标题
   → LLM 生成用途描述 → 缓存 `data/kb-map.json`（目录集变化才重新生成；LLM 失败降级为无描述版）。
3. **去重**：图片=文件字节 sha256；文字=脱敏正文 sha256；30 天窗（复用 dedup.window_days）；
   图片去重在视觉调用**之前**（省 LLM）；查询/回执内容不计哈希。
4. **URL 素材暂留 `_raw/wechat`**（文章需消化管线结构化，非散乱主因）；22:00 消化管线 scope 不变。
5. **图片资产集中存放** `_raw/wechat/assets`（Obsidian vault 全局 wiki 链接可解析），KB 分类目录只放 MD 引用。
6. **交付路径适配**：mobsidian_root 走 config.yaml（源码零硬编码，排查确认）；README 补交付 onboarding；
   控制台 UI 暴露 mobsidian_root 留后续台阶。

## 未验点与验证门

| 未验点 | 验证方法 | 验证时机 |
|---|---|---|
| KB 地图对他人知识库的适配质量 | 换一个目录结构差异大的 KB 跑 ensureKbMap 人工评估描述 | 交付时 |
| agent 选目录准确率 | E2E + 生产观察（bot.log 路由行 + 落点目录抽查） | 上线后持续 |
| 图片去重命中率 | seen-hashes.jsonl 计数 vs 重复注入测试 | 上线时 |

## 与既往 ADR 的关系

- ADR-1 红线不破坏：宁存勿丢（KB 写入即存储；失败件仍落 `_raw`）；护栏/原子 commit 不变（file_material 为 commit 终态）
- ADR-2 查询路径不变；检索范围自动覆盖新落点（searchMaterials 已扫 KB 分类目录）
- 22:00 消化管线角色不变（URL 素材结构化）；statusLine 状态持久化修复「跑过却显示从未运行」

## 落地进展

| 台阶 | 内容 | 状态 |
|------|------|------|
| 1 | HashIndex + KB 地图 + writeMaterialToDir + file_material/list_kb_folders 工具 + consumer 接线（去重/图片选目录/flows）+ statusLine 持久化 | 本次 |
| 2 | E2E：入库直写分类目录 + 重复注入去重回执 | 本次 |
| 3 | 生产观察（选目录准确率/去重命中）+ 交付 onboard 实测 | 持续 |
