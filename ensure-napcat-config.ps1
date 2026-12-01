# ============================================================
#  确保 NapCat 的 OneBot 配置里存在两个 WebSocket 客户端
#  - qq-multi-model  -> 127.0.0.1:6700/onebot（机器人）
#  - memory-logger   -> 127.0.0.1:6701（记忆记录器）
#  可重复运行，已存在则不重复添加
# ============================================================

param(
    [Parameter(Mandatory = $true)][string]$NapCatConfig,   # 配置目录
    [Parameter(Mandatory = $true)][string]$Uin,
    [Parameter(Mandatory = $true)][string]$Token
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$file = Join-Path $NapCatConfig "onebot11_$Uin.json"
if (-not (Test-Path $NapCatConfig)) { New-Item -ItemType Directory -Path $NapCatConfig -Force | Out-Null }
if (-not (Test-Path $file)) {
    # 随包安装时 config 目录是干净的（包内只带 napcat.json），这里先补一份默认 OneBot 配置，
    # 再交给下面的逻辑补齐两个 WS 客户端
    $default = [pscustomobject]@{
        musicSignUrl        = ''
        enableLocalFile2Url = $false
        parseMultMsg        = $false
        imageDownloadProxy  = ''
        timeout             = [pscustomobject]@{ baseTimeout = 10000; uploadSpeedKBps = 256; downloadSpeedKBps = 256; maxTimeout = 1800000 }
        network             = [pscustomobject]@{
            httpServers      = @()
            httpSseServers   = @()
            httpClients      = @()
            websocketServers = @()
            websocketClients = @()
            plugins          = @()
        }
    }
    [IO.File]::WriteAllText($file, ($default | ConvertTo-Json -Depth 12), $utf8NoBom)
    Write-Host "  [OK] 已生成默认 OneBot 配置：$file" -ForegroundColor Green
}

$json = [IO.File]::ReadAllText($file, [Text.Encoding]::UTF8) | ConvertFrom-Json
if (-not $json.network) {
    $json | Add-Member -NotePropertyName network -NotePropertyValue ([pscustomobject]@{}) -Force
}
foreach ($k in @('httpServers', 'httpSseServers', 'httpClients', 'websocketServers', 'websocketClients', 'plugins')) {
    if (-not $json.network.PSObject.Properties[$k]) {
        $json.network | Add-Member -NotePropertyName $k -NotePropertyValue @() -Force
    }
}

$clients = @($json.network.websocketClients)
$changed = $false

function Has-Client($list, $url) {
    foreach ($c in $list) { if ($c.url -eq $url) { return $true } }
    return $false
}

if (-not (Has-Client $clients 'ws://127.0.0.1:6700/onebot')) {
    $clients += [pscustomobject]@{
        name                = 'qq-multi-model'
        enable              = $true
        url                 = 'ws://127.0.0.1:6700/onebot'
        reportSelfMessage   = $false
        messagePostFormat   = 'array'
        token               = $Token
        debug               = $false
        heartInterval       = 30000
        reconnectInterval   = 3000
    }
    $changed = $true
    Write-Host "  [OK] 已补写机器人 WS 客户端（6700）" -ForegroundColor Green
}

if (-not (Has-Client $clients 'ws://127.0.0.1:6701/')) {
    $clients += [pscustomobject]@{
        name                = 'memory-logger'
        enable              = $true
        url                 = 'ws://127.0.0.1:6701/'
        reportSelfMessage   = $true
        messagePostFormat   = 'array'
        token               = ''
        debug               = $false
        heartInterval       = 30000
        reconnectInterval   = 3000
    }
    $changed = $true
    Write-Host "  [OK] 已补写记忆记录器 WS 客户端（6701）" -ForegroundColor Green
}

if ($changed) {
    $json.network.websocketClients = $clients
    [IO.File]::WriteAllText($file, ($json | ConvertTo-Json -Depth 12), $utf8NoBom)
} else {
    Write-Host "  [OK] OneBot 客户端配置已齐全" -ForegroundColor Green
}
