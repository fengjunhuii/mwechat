# 规格 · EXE 打包（行 11 中途立项）

> 需求来源：用户 2026-12-14「开发轻量桌面程序，把整个鲸吞打包成 EXE，双击直接启动，包含路径展示」。方案拍板见 docs/adr/ADR-4-exe-packaging.md。

## 1. 目标与产出物

`npm run exe` 产出 `release/mwechat.exe`——自包含单文件（Node 运行时 + 全部依赖内嵌），双击即跑，目标机免装 Node。config.yaml / .env / data/ / logs/ 与 EXE 同目录（绿色目录约定）。

## 2. 运行形态与路径契约

| 项 | dev（现状） | exe（新增） |
|---|---|---|
| 数据根 repoRoot | 仓库根（src/ 上级） | `dirname(process.execPath)`（EXE 所在目录） |
| 覆盖手段 | `WEKB_REPO_ROOT` 环境变量（两种模式皆生效，测试/高级用途） | 同左 |
| 检测 | `node:sea` 的 `isSea()` | 同左 |

## 3. 行为契约

- **E-1 双击启动**：控制台窗口显示实时日志（node.exe 控制台子系统自带），启动时打印**路径清单**（数据根 / config.yaml / .env / data / logs / 知识库根 / 控制台地址）。
- **E-2 锁占用**（已有实例运行中——watchdog 拉起或二次双击）：exe 模式打印「已在运行」+ 自动打开浏览器控制台 + exit 2；dev 模式行为保持现状（打印原因 exit 2）。
- **E-3 自动开控制台**：控制台 server 就绪后，exe 模式自动打开浏览器一次。测试逃逸口：`WEKB_NO_BROWSER=1` 跳过。
- **E-4 零回归**：非 exe 模式一切行为不变（watchdog 拉起 dist/main.js、npm run dev、控制台重启链）。

## 4. API 变更

GET `/api/status` 响应增加 `paths` 对象（05 规格已同步增列），鉴权与错误形态不变：

```
paths: { mode: 'exe'|'dev', exe_path?, root, config, env, data, logs, kb_root, console_url }
```

- `exe_path` 仅 `mode:'exe'` 时出现（EXE 绝对路径）。
- `kb_root` 取当前生效配置 `mobsidian_root`；`console_url` 固定 `http://127.0.0.1:6178`。
- 控制台概览页新增「路径」卡片，沿用概览卡片栅格逐项渲染上述字段（textContent，遵循 C-12 禁 innerHTML）。

## 5. 构建管线契约

`npm run exe` = `npm run build`（tsc→dist，watchdog 依赖不动）+ `node scripts/build-exe.mjs`：

1. esbuild bundle `src/main.ts` → `release/bundle.cjs`（platform=node / format=cjs / target=node22）
2. **构建期 patch**：jsdom `XMLHttpRequest-impl.js` 内 `require.resolve("./xhr-sync-worker.js")` 替换为恒等函数——esbuild CJS shim 无 `require.resolve`，模块加载期即炸；本项目只用 JSDOM 字符串解析，同步 XHR 路径不可达。patch 必须带注释说明出处
3. `node --experimental-sea-config` 产 blob → 拷贝 `process.execPath` → postject 注入（NODE_SEA_BLOB + sentinel fuse）
4. 打印产物体积与路径清单

`release/` 入 .gitignore。

## 6. 非目标（禁止顺手做）

代码签名 / 自定义图标 / 安装器与自解压 / 自动更新 / 非 Windows 打包 / 开机自启（watchdog 已覆盖）/ 多实例（服务锁已覆盖）/ 控制台启动顺序调整（console 仍在 gateway 之后）。

## 7. 验收标准

- **AC-1**：`npm run gate` 全绿（含新增 paths 单测）。
- **AC-2**：`npm run exe` 产出 `release/mwechat.exe` 并打印体积。
- **AC-3**：隔离目录冒烟——空目录放 EXE + 最小 config.yaml（mobsidian_root 指向临时目录）→ 启动日志含路径清单且 EXE 路径正确 → 进程存活后杀掉；`/api/status` 的 paths 由 dev 冒烟（smoke-console）+ buildPathsPayload 双模式单测共同覆盖。
- **AC-4**：dev 回归——`npm run dev` / watchdog-check / 控制台行为不变。
- **AC-5**：控制台概览渲染「路径」卡片全字段。
- **AC-6**：锁占用形态——EXE 存活期间二次启动 → 打印「已在运行」→ exit 2。
