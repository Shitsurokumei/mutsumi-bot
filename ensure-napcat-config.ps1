# ============================================================
#  确保 NapCat 的 OneBot 配置里存在两个 WebSocket 客户端
#  - qq-multi-model  -> 127.0.0.1:6700/onebot（机器人）
#  - memory-logger   -> 127.0.0.1:6701（记忆记录器）
#  可重复运行，已存在则不重复添加
# ============================================================

param(
    [Parameter(Mandatory = $true)][string]$NapCatConfig,   # 配置目录
    [Parameter(Mandatory = $true)][string]$Uin,
    # 注意：不能设成 Mandatory。全新安装的 config.yaml 里 access_token 是空串，
    # 命令行传 -Token "" 会被 PowerShell 当成「没给参数」，Mandatory 直接报错退出，
    # 结果 WS 客户端一个都没写进去（QQ 已登录但网关 0 连接就是这个原因）。
    [string]$Token = '',
    [int]$Port = 6700                                      # 网关端口（跟 config.yaml 的 onebot.port 保持一致）
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$botUrl = "ws://127.0.0.1:$Port/onebot"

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

if (-not (Has-Client $clients $botUrl)) {
    $clients += [pscustomobject]@{
        name                = 'qq-multi-model'
        enable              = $true
        url                 = $botUrl
        reportSelfMessage   = $false
        messagePostFormat   = 'array'
        token               = $Token
        debug               = $false
        heartInterval       = 30000
        reconnectInterval   = 3000
    }
    $changed = $true
    Write-Host "  [OK] 已补写机器人 WS 客户端（$Port）" -ForegroundColor Green
}
else {
    # 客户端在，但 token / enable 不对：网关会直接 close（日志「鉴权失败，断开连接」），
    # NapCat 界面依旧显示已登录。这里顺手对齐，自愈。
    foreach ($c in $clients) {
        if ($c.url -eq $botUrl) {
            if ([string]$c.token -ne $Token) {
                $c.token = $Token
                $changed = $true
                Write-Host '  [OK] 已对齐机器人 WS 客户端的 token' -ForegroundColor Green
            }
            if ($c.enable -eq $false) {
                $c.enable = $true
                $changed = $true
                Write-Host '  [OK] 已重新启用机器人 WS 客户端' -ForegroundColor Green
            }
        }
    }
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
