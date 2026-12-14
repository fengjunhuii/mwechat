# ADR-4 · EXE 打包方案（行 11）

- 状态：已接受（用户拍板方案 A）
- 日期：2026-12-14
- 关联规格：docs/specs/06-spec-exe-packaging.md

## 背景

用户需要一个「轻量桌面程序」：整个鲸吞打包成单个 EXE 双击即跑，并展示关键路径。本机工具链实测：Node v26.13.1、Bun 1.3.14、Go 1.27.4，dotnet 未安装。

## 备选方案

| 方案 | 形态 | 体积 | 独立分发（免装 Node） | 桌面窗口 |
|---|---|---|---|---|
| A. Node SEA 自包含单 EXE | 机器人+运行时全内嵌 | ~110MB | ✅ | 无（终端窗+浏览器控制台承接 UI） |
| B. Go 原生窗口启动器 | 小窗 spawn `node dist/main.js` | ~8MB | ❌（需本机 Node+项目目录） | ✅ |
| C. 混合（SEA+Go 小窗） | 两个 EXE | ~120MB | ✅ | ✅ |

## 决策

**方案 A（Node SEA）**。理由：用户原话「把整个 MV 打包成 EXE」的字面满足=自包含；项目刚做完开源发布准备，免装 Node 对分发友好；UI 由既有本地控制台（127.0.0.1:6178）承接，路径展示进控制台概览卡片，零新增 GUI 代码库。

## 已验/未验赌注

- ✅ 已验（打包冒烟 2026-12-14）：esbuild bundle 10.7MB 成功；SEA blob 产出 + postject 注入成功；源码无动态 import / require / 打包资产读取（全库唯一 import.meta.url 在 main.ts:17，SEA 感知改造后消失）。
- ⚠️ 已验出并修复：jsdom `XMLHttpRequest-impl.js` 顶层 `require.resolve` 在 esbuild CJS shim 下模块加载即炸（实测 exit=1 复现）→ 构建期对该文件做外科手术 patch（同步 XHR 本项目不可达）。
- 回退：若 bundle 路线后续劣化，SEA 可改「EXE + node_modules 同目录分发」形态，行为契约不变。

## 后果

- repoRoot 推导必须 SEA 感知（src/paths.ts，`WEKB_REPO_ROOT` 为测试 seam）。
- watchdog/dev 模式零改动（E-4 非目标红线）。
- 体积 ~110MB，不追求签名/图标（非目标）。
