#!/usr/bin/env node
/**
 * 行 11：把鲸吞打包成自包含单 EXE（Node SEA，规格 docs/specs/06-spec-exe-packaging.md）。
 * 管线：esbuild bundle → SEA blob → 拷贝 node.exe → postject 注入 → release/mwechat.exe
 * 运行：npm run exe
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile as readFileAsync } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { inject } from 'postject'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = dirname(scriptDir)
const outDir = join(repoRoot, 'release')
const bundlePath = join(outDir, 'bundle.cjs')
const seaConfigPath = join(outDir, 'sea-config.json')
const blobPath = join(outDir, 'sea-prep.blob')
const exePath = join(outDir, 'mwechat.exe')
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'

const XHR_NEEDLE = 'require.resolve("./xhr-sync-worker.js")'

/**
 * esbuild 的 CJS __require shim 不带 require.resolve，而 jsdom XMLHttpRequest-impl
 * 在模块顶层调 require.resolve("./xhr-sync-worker.js") → 冻结环境加载即炸（2026-12-14 冒烟实测 exit=1）。
 * 本项目只用 JSDOM 做字符串解析，同步 XHR 路径不可达，故构建期把该调用替换为恒等函数；
 * jsdom 升级后若该文件不再含此调用则放行原文件，由 main() 里的产物断言拒收（评审 F1：静默放行 =
 * EXE 正常出包但目标机加载即崩，远端无日志）。
 */
function patchJsdomXhrWorker(onApplied) {
  return {
    name: 'patch-jsdom-xhr-sync-worker',
    setup(build) {
      build.onLoad({ filter: /XMLHttpRequest-impl\.js$/ }, async (args) => {
        const src = await readFileAsync(args.path, 'utf8')
        if (!src.includes(XHR_NEEDLE)) return null
        onApplied()
        return { contents: src.replace(XHR_NEEDLE, 'function (p) { return p }'), loader: 'js' }
      })
    },
  }
}

async function assertPatchApplied(bundlePath) {
  const bundled = await readFileAsync(bundlePath, 'utf8')
  if (bundled.includes(XHR_NEEDLE)) {
    throw new Error('bundle 产物仍含 jsdom require.resolve 调用——patch 未生效，EXE 将在目标机加载期崩溃，拒绝出包')
  }
}

async function main() {
  mkdirSync(outDir, { recursive: true })
  for (const f of [bundlePath, blobPath, exePath]) rmSync(f, { force: true })

  let patchApplied = 0
  const patchPlugin = patchJsdomXhrWorker(() => { patchApplied += 1 })
  await esbuild.build({
    entryPoints: [join(repoRoot, 'src', 'main.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: bundlePath,
    logLevel: 'warning',
    plugins: [patchPlugin],
  })
  if (patchApplied !== 1) {
    throw new Error(`jsdom xhr-sync-worker patch 命中 ${patchApplied} 次（预期 1 次）——jsdom 结构可能已变化，拒绝出包`)
  }
  await assertPatchApplied(bundlePath)

  writeFileSync(seaConfigPath, JSON.stringify({
    main: bundlePath,
    output: blobPath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
  }))
  execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], { stdio: 'inherit' })

  copyFileSync(process.execPath, exePath)
  await inject(exePath, 'NODE_SEA_BLOB', await readFileAsync(blobPath), { sentinelFuse: SEA_FUSE })

  const mb = (statSync(exePath).size / 1024 / 1024).toFixed(1)
  console.log(`打包完成：${exePath}（${mb} MB）`)
  console.log('使用：config.yaml（可从 config.example.yaml 复制）与 .env 放到 EXE 同目录，双击启动；data/ logs/ 自动生成。')
}

main().catch((err) => {
  console.error('打包失败：', err)
  process.exit(1)
})
