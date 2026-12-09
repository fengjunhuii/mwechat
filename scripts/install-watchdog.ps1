# 注册 watchdog 计划任务（规格 P1-6 / A-7）：每 5 分钟跑一次 watchdog-check
# 用法：npm run watchdog:install（需在仓库根执行；注册前先 npm run build 产出 dist/main.js）
# 实现用 ScheduledTasks 模块 cmdlet（schtasks 的 /TR 引号转义在脚本里不可靠）
# 路径无空格时不加引号（示例：仓库路径无空格时不加引号）

$repoRoot = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node).Source
$checkScript = Join-Path $repoRoot "scripts\watchdog-check.mjs"

$action = New-ScheduledTaskAction -Execute $node -Argument $checkScript -WorkingDirectory $repoRoot
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable

Register-ScheduledTask -TaskName "WeKB-Watchdog" -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
if ($?) {
    Write-Output "OK: 计划任务 WeKB-Watchdog 已注册（每 5 分钟）"
} else {
    Write-Output "FAIL: 注册失败，可能需要管理员权限"
    exit 1
}
