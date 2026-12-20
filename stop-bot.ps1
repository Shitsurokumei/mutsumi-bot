# ============================================================
#  QQ 机器人停止脚本
#  由「停止睦子米.bat」调用
#
#  注意：NapCat 主进程的命令行是 `node.exe index.js`，不含 "NapCat"
#        字样，所以按可执行文件路径匹配；并且要反复杀几轮，
#        因为主进程会在 worker 被杀后把它重新拉起来。
#        知识网关与记忆记录器用的是系统 node（knowledge-gateway.js /
#        memory-logger.js），可执行文件路径不在本目录，所以按命令行关键字兜底。
# ============================================================

try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$root = $PSScriptRoot
if (-not $root) { $root = Split-Path -Parent $MyInvocation.MyCommand.Path }
$node = Join-Path (Join-Path $root 'NapCat') 'node.exe'

Write-Host ''
Write-Host '  正在停止 QQ 机器人...' -ForegroundColor Cyan
Write-Host ''

$killed = 0
$round = 0
while ($round -lt 6) {
    $round++
    $victims = @()
    $victims += @(Get-Process -Name 'qq-multi-model' -ErrorAction SilentlyContinue)
    $victims += @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
                  Where-Object { (($_.ExecutablePath -and $_.ExecutablePath -ieq $node) -or ($_.CommandLine -match 'knowledge-gateway\.js|memory-logger\.js')) -and ($_.CommandLine -notmatch 'panel-host\.js') })
    if ($victims.Count -eq 0) { break }

    foreach ($v in $victims) {
        $vid = if ($v.Id) { $v.Id } else { $v.ProcessId }
        $name = if ($v.ProcessName) { $v.ProcessName } else { 'node (NapCat)' }
        try {
            Stop-Process -Id $vid -Force -ErrorAction Stop
            Write-Host ("  [OK] 已停止 {0} (PID {1})" -f $name, $vid) -ForegroundColor Green
            $killed++
        } catch {}
    }
    Start-Sleep -Milliseconds 1500
}

# 清理 PyInstaller 残留解包目录
# 程序带 --runtime-tmpdir=_rt，正常退出会自己删；被强制杀掉就会留下一堆
# _MEI* 目录（每个几十 MB），这里顺手清掉。
$rtDir = Join-Path $root '_rt'
if (Test-Path $rtDir) {
    $meiDirs = @(Get-ChildItem $rtDir -Directory -Filter '_MEI*' -ErrorAction SilentlyContinue)
    $freed = 0
    foreach ($m in $meiDirs) {
        try {
            $sz = (Get-ChildItem $m.FullName -Recurse -File -ErrorAction SilentlyContinue |
                   Measure-Object -Property Length -Sum).Sum
            Remove-Item -LiteralPath $m.FullName -Recurse -Force -ErrorAction Stop
            $freed += $sz
        } catch {}
    }
    if ($meiDirs.Count -gt 0) {
        Write-Host ("  已清理 {0} 个临时解包目录，释放 {1:N0} MB" -f $meiDirs.Count, ($freed/1MB)) -ForegroundColor Green
    }
}

# 关掉启动器开出来的 cmd 窗口（它们的工作目录就是本文件夹，
# 留着会锁住目录，导致整个文件夹无法移动/重命名）
$winCount = 0
Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'qq-multi-model|NapCat|knowledge-gateway|知识网关' } | ForEach-Object {
        try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; $winCount++ } catch {}
    }
if ($winCount -gt 0) {
    Write-Host ("  已关闭 {0} 个程序窗口" -f $winCount) -ForegroundColor Green
}
Start-Sleep -Milliseconds 500

# 复查
$left = 0
$left += @(Get-Process -Name 'qq-multi-model' -ErrorAction SilentlyContinue).Count
$left += @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
           Where-Object { (($_.ExecutablePath -and $_.ExecutablePath -ieq $node) -or ($_.CommandLine -match 'knowledge-gateway\.js|memory-logger\.js')) -and ($_.CommandLine -notmatch 'panel-host\.js') }).Count

Write-Host ''
if ($killed -eq 0) {
    Write-Host '  没有找到正在运行的进程（可能已经停了）' -ForegroundColor Gray
} elseif ($left -gt 0) {
    Write-Host ("  已停止 {0} 个进程，仍有 {1} 个残留，请再运行一次" -f $killed, $left) -ForegroundColor Yellow
} else {
    Write-Host ("  完成，共停止 {0} 个进程" -f $killed) -ForegroundColor Green
}

# 语音服务
$ttsScript = Join-Path $root 'tools\tts-serve.ps1'
if (Test-Path $ttsScript) {
    try { & powershell -NoProfile -ExecutionPolicy Bypass -File $ttsScript -Stop | Out-Null } catch {}
}

# 语音转文字服务（9881）
Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'asr-serve\.py' } |
    ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force } catch {} }

# 看门狗（最后关，免得它把刚停的服务又拉起来）
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'watchdog\.js' } |
    ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force } catch {} }

# 端口复查
$still = @()
foreach ($port in @(6700, 6099)) {
    try {
        $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
        if ($c) { $still += $port }
    } catch {}
}
if ($still.Count -gt 0) {
    Write-Host ("  端口 {0} 仍在监听，占用者不是本程序" -f ($still -join ', ')) -ForegroundColor Yellow
} else {
    Write-Host '  端口 6700 / 6099 已释放' -ForegroundColor Green
}

Write-Host ''
Write-Host '  提示：Ollama 仍在后台运行（不影响，它空闲会自动卸载模型）。' -ForegroundColor Gray
Write-Host ''
