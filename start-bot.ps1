# ============================================================
#  QQ 机器人一键启动脚本
#  用法：双击桌面的「启动睦子米.bat」
#
#  流程：
#    1. 检查 qq-multi-model.exe / NapCat / config.yaml 是否齐全
#    2. 确认 Ollama 在 11434 上跑着（没跑就拉起来）
#    3. 清掉上一次残留的进程，避免端口冲突
#    4. 先开「机器人」窗口（它是反向 WS 服务端，先就位）
#    5. 等 6700 端口监听后，再开「NapCat」窗口用小号快速登录
#    6. 轮询日志确认 QQ 端真的连上了
# ============================================================

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

function Write-Step($msg) { Write-Host "  $msg" -ForegroundColor Cyan }
function Write-Ok($msg)   { Write-Host "  [OK]   $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "  [注意] $msg" -ForegroundColor Yellow }
function Write-Err($msg)  { Write-Host "  [错误] $msg" -ForegroundColor Red }

# ---------------------------------------------------------- 定位文件
$root = $PSScriptRoot
if (-not $root) { $root = Split-Path -Parent $MyInvocation.MyCommand.Path }
# 让 Node 信任系统里被安全软件（卡巴斯基等）注入的根证书，否则调用云端 API 会报 self-signed certificate
$caFile = Join-Path $root 'panel-data\extra-ca.pem'
if ((Test-Path $caFile) -and -not $env:NODE_EXTRA_CA_CERTS) { $env:NODE_EXTRA_CA_CERTS = $caFile }
$exe   = Join-Path $root 'qq-multi-model.exe'
$cfg   = Join-Path $root 'config.yaml'
$botlog= Join-Path $root 'logs\bot.log'
$ncdir = Join-Path $root 'NapCat'
$node  = Join-Path $ncdir 'node.exe'
$ncconf= Join-Path $ncdir 'napcat\config'

Write-Host ''
Write-Host '============================================================' -ForegroundColor White
Write-Host '  QQ 机器人启动器   qq-multi-model + NapCat' -ForegroundColor White
Write-Host '============================================================' -ForegroundColor White
Write-Host ''

# ---------------------------------------------------------- 1. 文件检查
Write-Step '[1/7] 检查文件...'
# 后端选择：gateway（知识网关，推荐）| bot（qq-multi-model）
$backend = 'bot'
$backendFile = Join-Path $root 'backend.txt'
if (Test-Path $backendFile) {
    $b = (Get-Content $backendFile -Raw -Encoding UTF8).Trim()
    if ($b) { $backend = $b }
}
$gwJs = Join-Path $root 'knowledge-gateway.js'

# 全新安装没有 backend.txt：默认用网关（代码在 knowledge-gateway.js，随包自带），
# 只有明确写了 bot 且 qq-multi-model.exe 真的存在时才走老后端。
if ($backend -eq 'bot' -and -not (Test-Path $exe) -and (Test-Path $gwJs)) {
    $backend = 'gateway'
    Write-Warn '没有 backend.txt，且未找到 qq-multi-model.exe —— 自动使用知识网关后端。'
}

$missing = @()
if ($backend -eq 'gateway') {
    if (-not (Test-Path $gwJs)) { $missing += "知识网关: $gwJs" }
} else {
    if (-not (Test-Path $exe)) { $missing += "机器人程序: $exe" }
}
if (-not (Test-Path $cfg))    { $missing += "配置文件: $cfg" }
if (-not (Test-Path $node))   { $missing += "NapCat 运行时: $node" }
if (-not (Test-Path $ncconf)) { $missing += "NapCat 配置目录: $ncconf" }
if ($missing.Count -gt 0) {
    Write-Err '以下文件缺失，无法启动：'
    $missing | ForEach-Object { Write-Host "         - $_" -ForegroundColor Red }
    exit 1
}
Write-Ok '文件齐全'

# ---------------------------------------------------------- 2. 读取配置
$uin = $null
$obFile = Get-ChildItem (Join-Path $ncconf 'onebot11_*.json') -ErrorAction SilentlyContinue |
          Where-Object { $_.Name -match 'onebot11_(\d+)\.json' } |
          Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($obFile -and $obFile.Name -match 'onebot11_(\d+)\.json') { $uin = $Matches[1] }
if (-not $uin) {
    Write-Warn '还没有登录记录，这是首次运行，改为扫码登录模式。'
    Write-Step '启动 NapCat（扫码登录）...'
    Start-Process -FilePath 'cmd.exe' `
        -ArgumentList '/k', 'chcp 65001>nul && title NapCat - 扫码登录 && node.exe index.js' `
        -WorkingDirectory $ncdir | Out-Null
    Start-Sleep -Seconds 10
    $qr = Join-Path $ncdir 'napcat\cache\qrcode.png'
    Write-Host ''
    Write-Host '  请用手机 QQ 扫描 NapCat 窗口里的二维码，或打开这张图：' -ForegroundColor Yellow
    Write-Host "    $qr" -ForegroundColor Yellow
    Write-Host ''
    Write-Host '  登录成功后，再双击一次「启动睦子米」，脚本会自动补写 WebSocket 配置并接入。' -ForegroundColor Yellow
    Write-Host ''
    Read-Host '按回车键退出'
    exit 0
}

$token = ''
$modelLine = ''
$cfgText = [IO.File]::ReadAllText($cfg, [Text.Encoding]::UTF8)
if ($cfgText -match 'access_token:\s*"([^"]*)"') { $token = $Matches[1] }
if ($cfgText -match 'model:\s*"([^"]*)"')       { $modelLine = $Matches[1] }

Write-Ok "QQ 小号: $uin"
Write-Ok "默认模型: $modelLine"

# 确保 NapCat 里的两个 WebSocket 客户端存在（首次登录后需要补写）
# 走 tools\fix-onebot.ps1：它会处理「token 为空不能传 -Token""」和端口读取，
# 并回读校验真的写进去了；面板的「修复接入」用的也是它。
$fixScript = Join-Path $root 'tools\fix-onebot.ps1'
if (Test-Path $fixScript) {
    $fixOut = & powershell -NoProfile -ExecutionPolicy Bypass -File $fixScript 2>&1
    $fixRes = ([string](@($fixOut) | Where-Object { ([string]$_).Trim().StartsWith('RESULT=') } | Select-Object -First 1)).Trim()
    if ($fixRes -eq 'RESULT=OK') { Write-Ok 'WS 客户端已就绪（6700）' }
    elseif ($fixRes -eq 'RESULT=NOLOGIN') { Write-Warn '还没有登录记录：先扫码登录，再双击一次本脚本' }
    else { Write-Warn 'WS 客户端补写失败，登录后点面板「修复接入」' }
} else {
    $ensureScript = Join-Path $root 'ensure-napcat-config.ps1'
    if (Test-Path $ensureScript) {
        & powershell -NoProfile -ExecutionPolicy Bypass -File $ensureScript -NapCatConfig $ncconf -Uin $uin
    }
}

# ---------------------------------------------------------- 3. Ollama
Write-Step '[2/7] 检查 Ollama (11434)...'
$ollamaUp = $false
try { $ollamaUp = [bool](Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue) } catch {}
if ($ollamaUp) {
    Write-Ok 'Ollama 正在运行'
} else {
    Write-Warn 'Ollama 没在跑，尝试拉起...'
    # 安装包自带 ollama\ 就在安装目录；也兼容用户自己装在 LOCALAPPDATA 的情况
    $ollamaExe = @(
        (Join-Path $root 'ollama\ollama.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe')
    ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if ($ollamaExe) {
        Start-Process -FilePath $ollamaExe -ArgumentList 'serve' -WindowStyle Hidden
        $sw = [Diagnostics.Stopwatch]::StartNew()
        while ($sw.Elapsed.TotalSeconds -lt 30) {
            Start-Sleep -Milliseconds 500
            try { if (Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue) { $ollamaUp = $true; break } } catch {}
        }
        if ($ollamaUp) { Write-Ok 'Ollama 已启动' } else { Write-Warn 'Ollama 仍未就绪，机器人可能无法回复' }
    } else {
        Write-Warn '安装目录和 LOCALAPPDATA 里都没找到 ollama.exe，请手动启动 Ollama'
    }
}

# 语音服务（CPU 推理，端口 9880）：启动失败不影响聊天
$ttsScript = Join-Path $root 'tools\tts-serve.ps1'
if (Test-Path $ttsScript) {
    Write-Step '启动语音服务（CPU 推理）...'
    try { & powershell -NoProfile -ExecutionPolicy Bypass -File $ttsScript } catch { Write-Warn ('语音服务启动失败：' + $_.Exception.Message) }
}

# ---------------------------------------------------------- 4. 清理旧进程
# 注意：NapCat 主进程的命令行是 `node.exe index.js`，不含 "NapCat" 字样，
#       所以必须按可执行文件路径匹配，否则会漏杀主进程、它又把 worker 拉起来。
Write-Step '[3/7] 清理上一次的进程...'
$killed = 0
$round = 0
while ($round -lt 6) {
    $round++
    $victims = @()
    $victims += @(Get-Process -Name 'qq-multi-model' -ErrorAction SilentlyContinue)
    $victims += @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
                  Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $node })
    if ($victims.Count -eq 0) { break }
    foreach ($v in $victims) {
        $vid = if ($v.Id) { $v.Id } else { $v.ProcessId }
        try { Stop-Process -Id $vid -Force -ErrorAction Stop; $killed++ } catch {}
    }
    Start-Sleep -Milliseconds 1500
}
if ($killed -gt 0) { Write-Ok "已停止 $killed 个旧进程" } else { Write-Ok '没有残留进程' }

# 网关 / 记忆记录器 / 看门狗 / ASR：这几类是系统 node 与 python，不在上面的匹配里，
# 但必须一起清掉——不然旧看门狗会在你手动启动时同时再拉一个网关，端口就打架。
$extra = @()
$extra += @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -match 'knowledge-gateway\.js|memory-logger\.js|watchdog\.js' })
$extra += @(Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -match 'asr-serve\.py' })
foreach ($v in $extra) { try { Stop-Process -Id $v.ProcessId -Force; $killed++ } catch {} }
if ($extra.Count -gt 0) { Write-Ok "已停掉 $($extra.Count) 个后台服务进程（网关/记录器/看门狗/ASR）"; Start-Sleep -Seconds 2 }

# 清理上次被强制杀掉留下的临时解包目录（每个 _MEI* 占几十 MB）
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
        Write-Ok ("已清理 {0} 个临时解包目录，释放 {1:N0} MB" -f $meiDirs.Count, ($freed/1MB))
    }
}

Start-Sleep -Seconds 1

# 确认端口真的空出来了
$blocked = @()
foreach ($port in @(6700, 6099)) {
    try {
        if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { $blocked += $port }
    } catch {}
}
if ($blocked.Count -gt 0) {
    Write-Warn ("端口 {0} 仍被占用，可能不是本程序占的" -f ($blocked -join ', '))
} else {
    Write-Ok '端口 6700 / 6099 已空出'
}

# 语音转文字服务（CPU，端口 9881）：语音消息靠它
$asrPy = Join-Path $root 'tts\runtime\python.exe'
$asrScript = Join-Path $root 'tools\asr-serve.py'
if ((Test-Path $asrPy) -and (Test-Path $asrScript)) {
    Write-Step '启动语音转文字服务（端口 9881）...'
    try {
        $env:PYTHONIOENCODING = 'utf-8'
        Start-Process -FilePath $asrPy -ArgumentList @($asrScript, '9881') -WorkingDirectory $root -WindowStyle Hidden | Out-Null
    } catch { Write-Warn ('语音转文字服务启动失败：' + $_.Exception.Message) }
}


# ---------------------------------------------------------- 5. 启动机器人
Write-Step '[4/7] 整理主号私聊记忆...'
$ingest = Join-Path $root 'ingest-memory.ps1'
if (Test-Path $ingest) {
    try {
        $ingestOut = & powershell -NoProfile -ExecutionPolicy Bypass -File $ingest 2>&1
        $ingestOut | ForEach-Object { Write-Host "  $_" }
    } catch {
        Write-Warn ('记忆整理出错（不影响启动）：' + $_.Exception.Message)
    }
} else {
    Write-Warn '找不到 ingest-memory.ps1，跳过记忆整理'
}

if ($backend -eq 'gateway') {
    Write-Step '[5/7] 启动知识网关（新窗口）...'
    Start-Process -FilePath 'cmd.exe' `
        -ArgumentList '/k', "chcp 65001>nul && title 知识网关 && echo   正在启动知识网关... && `"$node`" knowledge-gateway.js" `
        -WorkingDirectory $root | Out-Null
} else {
    Write-Step '[5/7] 启动机器人（新窗口）...'
    Start-Process -FilePath 'cmd.exe' `
        -ArgumentList '/k', 'chcp 65001>nul && title qq-multi-model && echo   正在启动机器人... && qq-multi-model.exe' `
        -WorkingDirectory $root | Out-Null
}

$ok = $false
$sw = [Diagnostics.Stopwatch]::StartNew()
while ($sw.Elapsed.TotalSeconds -lt 40) {
    Start-Sleep -Milliseconds 500
    try { if (Get-NetTCPConnection -LocalPort 6700 -State Listen -ErrorAction SilentlyContinue) { $ok = $true; break } } catch {}
}
if ($ok) { Write-Ok '机器人已在 127.0.0.1:6700 监听' }
else {
    Write-Err '等了 40 秒，6700 端口还没监听。请查看「qq-multi-model」窗口里的报错。'
    Write-Host '         常见原因：端口被别的程序占用，或 config.yaml 写错。' -ForegroundColor Yellow
    Write-Host ''
    Read-Host '按回车键退出'
    exit 1
}

# 记录日志当前长度，用于只查找新内容
$logStart = 0
if (Test-Path $botlog) { $logStart = (Get-Item $botlog).Length }

# ---------------------------------------------------------- 6. 启动 NapCat
Write-Step '[6/7] 启动记忆记录器（后台，仅记主号私聊）...'
$loggerJs = Join-Path $root 'memory-logger.js'
if (Test-Path $loggerJs) {
    # 解析记忆目录（memory-path.txt 优先，盘符不可用则退回本地 memory\）
    $memDir = Join-Path $root 'memory'
    $memPathFile = Join-Path $root 'memory-path.txt'
    if (Test-Path $memPathFile) {
        $cand = (Get-Content $memPathFile -Raw -Encoding UTF8).Trim()
        if ($cand) {
            $driveRoot = [IO.Path]::GetPathRoot($cand)
            if ($driveRoot -and (Test-Path $driveRoot)) { $memDir = $cand }
            else { Write-Warn "记忆盘 $driveRoot 不可用，记忆将写到本地 $memDir" }
        }
    }
    if (-not (Test-Path $memDir)) { New-Item -ItemType Directory -Path $memDir -Force | Out-Null }
    $env:MEMORY_DIR = $memDir
    $env:MEMORY_BASE = $root
    Start-Process -FilePath $node -ArgumentList 'memory-logger.js' -WorkingDirectory $root `
        -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $memDir 'logger.out') `
        -RedirectStandardError  (Join-Path $memDir 'logger.err') | Out-Null
    $sw2 = [Diagnostics.Stopwatch]::StartNew()
    $up = $false
    while ($sw2.Elapsed.TotalSeconds -lt 10) {
        Start-Sleep -Milliseconds 400
        try { if (Get-NetTCPConnection -LocalPort 6701 -State Listen -ErrorAction SilentlyContinue) { $up = $true; break } } catch {}
    }
    if ($up) { Write-Ok "记录器已在 127.0.0.1:6701 监听（记忆目录：$memDir）" } else { Write-Warn '记录器没起来，本次不会积累记忆' }
} else {
    Write-Warn '找不到 memory-logger.js，跳过'
}

# 控制台（6702）：独立进程；只运行「启动睦子米.bat」时也要能打开控制台
$panelUp = $false
try { $panelUp = [bool](Get-NetTCPConnection -LocalPort 6702 -State Listen -ErrorAction SilentlyContinue) } catch {}
if (-not $panelUp) {
    Write-Step '启动控制台（6702）...'
    try {
        Start-Process -FilePath $node -ArgumentList 'tools\panel-host.js' -WorkingDirectory $root -WindowStyle Hidden | Out-Null
        $sw3 = [Diagnostics.Stopwatch]::StartNew()
        while ($sw3.Elapsed.TotalSeconds -lt 15) {
            Start-Sleep -Milliseconds 400
            try { if (Get-NetTCPConnection -LocalPort 6702 -State Listen -ErrorAction SilentlyContinue) { $panelUp = $true; break } } catch {}
        }
        if ($panelUp) { Write-Ok '控制台已启动：http://127.0.0.1:6702' }
        else { Write-Warn '控制台没起来，可手动运行 tools\panel-host.js 看报错' }
    } catch { Write-Warn ('控制台启动失败：' + $_.Exception.Message) }
} else {
    Write-Ok '控制台已在运行（6702）'
}

Write-Step '[7/7] 启动 NapCat（新窗口，快速登录）...'
Start-Process -FilePath 'cmd.exe' `
    -ArgumentList '/k', "chcp 65001>nul && title NapCat - $uin && echo   正在启动 NapCat... && node.exe index.js -q $uin" `
    -WorkingDirectory $ncdir | Out-Null

Write-Step '     等待 QQ 端接入...'
# 网关模式看 gateway.log，机器人模式看 bot.log
$watchLog = $botlog
$watchPat = 'QQ 端已连接'
if ($backend -eq 'gateway') {
    $watchLog = Join-Path $root 'knowledge\gateway.log'
    $watchPat = 'QQ 端已连入|QQ 端已连接'
}
$connected = $false
$sw = [Diagnostics.Stopwatch]::StartNew()
while ($sw.Elapsed.TotalSeconds -lt 60) {
    Start-Sleep -Milliseconds 800
    if (Test-Path $watchLog) {
        try {
            $fs = [IO.File]::Open($watchLog, 'Open', 'Read', 'ReadWrite')
            $fs.Seek(0, 'Begin') | Out-Null
            $sr = New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8)
            $newText = $sr.ReadToEnd()
            $sr.Close(); $fs.Close()
            if ($newText -match $watchPat) { $connected = $true; break }
        } catch {}
    }
}

Write-Host ''
Write-Host '============================================================' -ForegroundColor White
if ($connected) {
    Write-Host '  启动完成，机器人已上线' -ForegroundColor Green
} else {
    Write-Host '  机器人已启动，但还没看到 QQ 端接入' -ForegroundColor Yellow
}
Write-Host '============================================================' -ForegroundColor White
Write-Host ''
Write-Host "  QQ 小号   : $uin" -ForegroundColor Gray
Write-Host "  默认模型  : $modelLine" -ForegroundColor Gray
Write-Host "  WebUI     : http://127.0.0.1:6099/webui" -ForegroundColor Gray
Write-Host ("  运行日志  : " + $(if ($backend -eq 'gateway') { Join-Path $root 'knowledge\gateway.log' } else { $botlog })) -ForegroundColor Gray
$panelPortFile = Join-Path $root 'panel-data\panel-port.txt'
if (Test-Path $panelPortFile) {
    $panelPort = (Get-Content $panelPortFile -Raw -ErrorAction SilentlyContinue)
    if ($panelPort) {
        Write-Host ("  控制台    : http://127.0.0.1:" + $panelPort.Trim() + "  （口令见 panel-data\panel-password.txt）") -ForegroundColor Gray
    }
}
Write-Host ''
if (-not $connected) {
    Write-Host '  如果 NapCat 窗口提示需要扫码：' -ForegroundColor Yellow
    Write-Host "    $ncdir\napcat\cache\qrcode.png" -ForegroundColor Yellow
    Write-Host '  （快速登录可能要等几秒，或者凭证过期了需要重新扫码）' -ForegroundColor Yellow
    Write-Host ''
}
# 看门狗最后启动：此时网关与记录器已经在跑，它不会把"正在启动"误判成"挂了"
$watchdog = Join-Path $root 'tools\watchdog.js'
if (Test-Path $watchdog) {
    try { Start-Process -FilePath $node -ArgumentList @($watchdog) -WorkingDirectory $root -WindowStyle Hidden | Out-Null }
    catch { Write-Warn ('看门狗启动失败：' + $_.Exception.Message) }
}

Write-Host '  两个新窗口请保持开着，关掉就等于停掉服务。' -ForegroundColor Gray
Write-Host '  要停止请双击「停止睦子米.bat」。' -ForegroundColor Gray
Write-Host ''
Read-Host '按回车键关闭本窗口（不影响机器人运行）'
