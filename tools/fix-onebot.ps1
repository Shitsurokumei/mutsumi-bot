# ============================================================
#  fix-onebot.ps1 —— 补写 NapCat 的 OneBot 反向 WS 客户端（网关接入）
#
#  背景：全新安装的包里不带 NapCat 的 onebot11_<uin>.json，
#        它要等 QQ 扫码登录成功后才由 NapCat 自己生成，而生成出来的是
#        network.websocketClients = [] 的空配置 —— 于是出现
#        「QQ 已登录 / 网关 0 连接 / 账号 —」。
#        以前只有 start-bot.ps1 会补写，面板的启动/重启 NapCat 都不会。
#
#  用法：
#    powershell -NoProfile -ExecutionPolicy Bypass -File tools\fix-onebot.ps1
#    powershell ... -File tools\fix-onebot.ps1 -Port 6700
#
#  输出（机器可读，ASCII）：
#    RESULT=OK / RESULT=NOLOGIN / RESULT=FAIL
#    UIN=xxxx / PORT=xxxx / URL=ws://... / FILE=... / CLIENTS=n / MSG=...
#
#  只写配置，不重启 NapCat；重启由调用方决定。
# ============================================================
param(
    [int]$Port = 0
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cfg = Join-Path $root 'config.yaml'
$ncConf = Join-Path $root 'NapCat\napcat\config'
$ensure = Join-Path $root 'ensure-napcat-config.ps1'

if (-not (Test-Path $ensure)) { Write-Output 'RESULT=FAIL'; Write-Output 'MSG=ensure-napcat-config.ps1 missing'; exit 1 }
if (-not (Test-Path $ncConf)) { Write-Output 'RESULT=FAIL'; Write-Output 'MSG=NapCat config dir missing'; exit 1 }

# 端口：优先命令行，其次 config.yaml 的 onebot.port，最后 6700
$cfgPort = 6700
$token = ''
try {
    $txt = [IO.File]::ReadAllText($cfg, [Text.Encoding]::UTF8)
    if ($txt -match 'access_token:\s*"([^"]*)"') { $token = $Matches[1] }
    $i = $txt.IndexOf("onebot:")
    if ($i -ge 0) {
        $sub = $txt.Substring($i)
        $m = [regex]::Match($sub, '(?m)^\s*port:\s*(\d+)')
        if ($m.Success) { $cfgPort = [int]$m.Groups[1].Value }
    }
} catch { }
if ($Port -le 0) { $Port = $cfgPort }

$files = @(Get-ChildItem (Join-Path $ncConf 'onebot11_*.json') -ErrorAction SilentlyContinue |
           Sort-Object LastWriteTime -Descending)
if ($files.Count -eq 0) {
    Write-Output 'RESULT=NOLOGIN'
    Write-Output 'MSG=no onebot11_<uin>.json yet (QQ not logged in)'
    exit 2
}

$want = 'ws://127.0.0.1:' + $Port + '/onebot'
$ok = $false
$lastMsg = ''

foreach ($f in $files) {
    if ($f.Name -notmatch 'onebot11_(\d+)\.json') { continue }
    $uin = $Matches[1]

    # 1) 调 ensure-napcat-config.ps1 补两个客户端（幂等）
    #    注意：token 为空时不能传 -Token ""（会被当成“没给参数”），直接省掉这个参数
    try {
        $args2 = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $ensure,
                   '-NapCatConfig', $ncConf, '-Uin', $uin, '-Port', [string]$Port)
        if ($token) { $args2 += @('-Token', $token) }
        & powershell @args2 | Out-Null
    } catch {
        $lastMsg = 'ensure script error: ' + $_.Exception.Message
    }

    # 2) 回读校验：真的写进去了、且 enable 不是 false
    $has = $false
    $count = 0
    try {
        $j = [IO.File]::ReadAllText($f.FullName, [Text.Encoding]::UTF8) | ConvertFrom-Json
        $clients = @($j.network.websocketClients)
        $count = $clients.Count
        foreach ($c in $clients) {
            if ($c -and ([string]$c.url).Trim() -eq $want -and $c.enable -ne $false) { $has = $true }
        }
    } catch {
        $lastMsg = 'read back error: ' + $_.Exception.Message
    }

    if ($has) {
        Write-Output 'RESULT=OK'
        Write-Output ('UIN=' + $uin)
        Write-Output ('PORT=' + $Port)
        Write-Output ('URL=' + $want)
        Write-Output ('CLIENTS=' + $count)
        Write-Output ('FILE=' + $f.FullName)
        $ok = $true
        break
    }
}

if (-not $ok) {
    Write-Output 'RESULT=FAIL'
    if ($lastMsg) { Write-Output ('MSG=' + $lastMsg) } else { Write-Output 'MSG=could not write websocketClients' }
    exit 1
}
exit 0
