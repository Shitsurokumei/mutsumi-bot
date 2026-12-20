# 睦子米服务启停（非交互，供控制台面板调用）
# 用法：powershell -File tools\bot-service.ps1         启动全部
#       powershell -File tools\bot-service.ps1 -Stop   停止全部
param([switch]$Stop)

try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
$root = Split-Path -Parent $PSScriptRoot
# 信任安全软件的中间人根证书（存在时才设），否则云端 API 会报证书错误
$caFile = Join-Path $root 'panel-data\extra-ca.pem'
if ((Test-Path $caFile) -and -not $env:NODE_EXTRA_CA_CERTS) { $env:NODE_EXTRA_CA_CERTS = $caFile }
# 清掉外部 shell 可能带来的 PYTHONUTF8：部分 .pth 文件不是 UTF-8，带上它 TTS/ASR 的 python 启动会直接崩
Remove-Item Env:PYTHONUTF8 -ErrorAction SilentlyContinue
$napcatNode = Join-Path $root 'NapCat\node.exe'
$node = if (Test-Path $napcatNode) { $napcatNode } else { 'node.exe' }
# 没装 Node 的机器也要能起网关：优先用安装包自带的 NapCat\node.exe
$sysNode = $node

function PortUp($p) {
    try { return [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) } catch { return $false }
}
function Info($m) { Write-Output $m }

if ($Stop) {
    Info '正在停止…'
    $stopPs = Join-Path $root 'stop-bot.ps1'
    if (Test-Path $stopPs) {
        & powershell -NoProfile -ExecutionPolicy Bypass -File $stopPs | Out-Null
    } else {
        # 没有 stop-bot 就按端口杀
        foreach ($port in @(6700, 6701, 9880, 9881)) {
            $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
            if ($c) { try { Stop-Process -Id $c.OwningProcess -Force } catch {} }
        }
    }
    Start-Sleep -Seconds 1
    $left = @()
    foreach ($port in @(6700, 6701, 9880, 9881)) { if (PortUp $port) { $left += $port } }
    if ($left.Count) { Info ('已发送停止，但端口仍占用: ' + ($left -join ', ')) }
    else { Info '已停止（网关 / 记录器 / TTS / ASR）' }
    return
}

Info '正在启动…'

# 1) Ollama
if (-not (PortUp 11434)) {
    $ollama = @(
        (Join-Path $root 'ollama\ollama.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe')
    ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if ($ollama) {
        Start-Process -FilePath $ollama -ArgumentList 'serve' -WindowStyle Hidden | Out-Null
        Start-Sleep -Seconds 3
        Info ('Ollama: ' + $(if (PortUp 11434) { '已启动' } else { '启动失败（模型可能不可用）' }))
    } else {
        Info 'Ollama: 没找到程序，跳过'
    }
} else { Info 'Ollama: 已在运行' }

# 1.5) 补写 OneBot 反向 WS 客户端
# 全新安装的包里不带 onebot11_<uin>.json：NapCat 扫码登录后才自己生成，而且生成的是空配置
# （network.websocketClients = []）——这样 QQ 已登录、网关却是 0 连接。面板启动路径以前不补写，
# 只有 start-bot.ps1 补，所以纯面板操作的用户永远连不上。这里每次启动都先补一次（幂等）。
$fixPs = Join-Path $root 'tools\fix-onebot.ps1'
if (Test-Path $fixPs) {
    $fixOut = & powershell -NoProfile -ExecutionPolicy Bypass -File $fixPs 2>&1
    $res = @($fixOut) | Where-Object { ([string]$_).Trim().StartsWith('RESULT=') } | Select-Object -First 1
    $res = ([string]$res).Trim()
    if ($res -eq 'RESULT=OK') { Info '接入配置: 已就绪（6700 客户端已在 NapCat 配置里）' }
    elseif ($res -eq 'RESULT=NOLOGIN') { Info '接入配置: 还没有登录记录，扫码登录后点面板「修复接入」' }
    else { Info '接入配置: 补写失败，登录后点面板「修复接入」' }
}

# 2) NapCat（输出同时写到 logs\napcat.out.log，控制台网页里能直接看）
$napcatKids = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'index\.js' }
if ($napcatKids) { Info 'NapCat: 已在运行' }
else {
    $ncDir = Join-Path $root 'NapCat'
    if (Test-Path (Join-Path $ncDir 'node.exe')) {
        $ncLog = Join-Path $root 'logs\napcat.out.log'
        New-Item -ItemType Directory -Path (Join-Path $root 'logs') -Force | Out-Null
        Start-Process -FilePath 'cmd.exe' -WorkingDirectory $ncDir `
            -ArgumentList '/c', ('chcp 65001>nul && title NapCat && node.exe index.js > "' + $ncLog + '" 2>&1') `
            -WindowStyle Hidden | Out-Null
        Info 'NapCat: 已启动（后台静默运行，不占任务栏；二维码在控制台网页上看，输出记在 logs\napcat.out.log）'
        Start-Sleep -Seconds 3
    } else { Info 'NapCat: 目录不完整，跳过' }
}

# 3) 知识网关
if (PortUp 6700) { Info '网关: 已在运行' }
else {
    Start-Process -FilePath $sysNode -ArgumentList 'knowledge-gateway.js' -WorkingDirectory $root -WindowStyle Hidden | Out-Null
    $t = 0
    while ($t -lt 20 -and -not (PortUp 6700)) { Start-Sleep -Milliseconds 500; $t++ }
    Info ('网关: ' + $(if (PortUp 6700) { '已启动（6700）' } else { '启动超时' }))
}

# 4) 记忆记录器
if (PortUp 6701) { Info '记录器: 已在运行' }
else {
    $memDir = Join-Path $root 'memory'
    $memPathFile = Join-Path $root 'memory-path.txt'
    if (Test-Path $memPathFile) {
        $cand = (Get-Content $memPathFile -Raw -Encoding UTF8).Trim()
        if ($cand) { $memDir = $cand }
    }
    if (-not (Test-Path $memDir)) { New-Item -ItemType Directory -Path $memDir -Force | Out-Null }
    $env:MEMORY_DIR = $memDir
    $env:MEMORY_BASE = $root
    Start-Process -FilePath $node -ArgumentList 'memory-logger.js' -WorkingDirectory $root -WindowStyle Hidden | Out-Null
    Start-Sleep -Seconds 2
    Info ('记录器: ' + $(if (PortUp 6701) { '已启动（6701）' } else { '启动失败' }))
}

# 5) TTS
if (PortUp 9880) { Info 'TTS: 已在运行' }
else {
    $tts = Join-Path $root 'tools\tts-serve.ps1'
    if (Test-Path $tts) {
        Start-Process -FilePath 'powershell' -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $tts -WindowStyle Hidden | Out-Null
        Info 'TTS: 正在后台加载（首次约 40 秒）'
    } else { Info 'TTS: 没有 tts-serve.ps1，跳过' }
}

# 6) ASR
if (PortUp 9881) { Info 'ASR: 已在运行' }
else {
    $py = Join-Path $root 'tts\runtime\python.exe'
    $asr = Join-Path $root 'tools\asr-serve.py'
    if ((Test-Path $py) -and (Test-Path $asr)) {
        Start-Process -FilePath $py -ArgumentList $asr, '9881' -WorkingDirectory $root -WindowStyle Hidden | Out-Null
        Info 'ASR: 已启动（9881，加载约 10 秒）'
    } else { Info 'ASR: 运行时缺失，跳过' }
}

# 7) 看门狗（最后启动）
$wdRunning = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'watchdog\.js' }
if ($wdRunning) { Info '看门狗: 已在运行' }
else {
    Start-Process -FilePath $sysNode -ArgumentList 'tools\watchdog.js' -WorkingDirectory $root -WindowStyle Hidden | Out-Null
    Info '看门狗: 已启动'
}
Info '启动流程完成'