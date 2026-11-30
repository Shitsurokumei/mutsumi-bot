# 睦子米 · NapCat WebUI 独立窗口（Microsoft Edge 应用模式）
#   · 独立窗口、无地址栏，跟日常浏览器的标签页分开
#   · 用单独的 user-data-dir，不影响你平时用的 Edge
#   · NapCat 没在运行时会问你要不要先启动它（输出仍写到 logs\napcat.out.log）
# 用法：双击 M:\睦子米\NapCat面板.bat
#       或 powershell -NoProfile -ExecutionPolicy Bypass -File tools\open-webui.ps1
#       只检查不启动：... -File tools\open-webui.ps1 -DryRun
param([switch]$DryRun)

try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$root = Split-Path -Parent $PSScriptRoot
$cfgPath = Join-Path $root 'NapCat\napcat\config\webui.json'
$profile = Join-Path $root 'panel-data\webui-profile'

function Say($m) { Write-Output $m }

function Msg($text, $icon = 'Information') {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($text, '睦子米 · NapCat 面板', 'OK', $icon) | Out-Null
  } catch { Say $text }
}
function Ask($text) {
  Add-Type -AssemblyName System.Windows.Forms
  $r = [System.Windows.Forms.MessageBox]::Show($text, '睦子米 · NapCat 面板', 'YesNo', 'Question')
  return ($r -eq 'Yes')
}

function PortUp($p) {
  try { return [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) } catch { return $false }
}

# 1) 读 WebUI 配置（端口 + 登录令牌）
if (-not (Test-Path $cfgPath)) {
  Msg "找不到 NapCat 的 webui.json：`n$cfgPath`n`n请确认 NapCat 目录是完整的。"
  exit 1
}
try {
  $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
} catch {
  Msg "webui.json 读不出来（格式坏了？）：`n$($_.Exception.Message)"
  exit 1
}
$port = if ($cfg.port) { [int]$cfg.port } else { 6099 }
$token = [string]$cfg.token
if (-not $token) {
  Msg 'webui.json 里没有 token，没办法自动登录 WebUI。'
  exit 1
}

# 2) NapCat 没起来就先拉起来
if (-not (PortUp $port)) {
  Say "NapCat 的 WebUI（$port）没在监听。"
  if ($DryRun) {
    Say '(DryRun) 正常运行时这里会弹窗询问是否启动 NapCat。'
  } else {
    if (-not (Ask "NapCat 没在运行，现在启动它吗？`n`n启动后如果要求扫码，二维码也会显示在「睦子米控制台 → QQ 连接」里，手机上也能扫。")) {
      Say '已取消。'
      exit 0
    }
    $ncDir = Join-Path $root 'NapCat'
    $ncLog = Join-Path $root 'logs\napcat.out.log'
    New-Item -ItemType Directory -Path (Join-Path $root 'logs') -Force | Out-Null
    if (-not (Test-Path (Join-Path $ncDir 'node.exe'))) {
      Msg "NapCat 目录不完整，找不到 node.exe：`n$ncDir"
      exit 1
    }
    Start-Process -FilePath 'cmd.exe' -WorkingDirectory $ncDir `
      -ArgumentList '/c', ('chcp 65001>nul && title NapCat && node.exe index.js > "' + $ncLog + '" 2>&1') `
      -WindowStyle Hidden | Out-Null
    Say '已启动 NapCat，等待 WebUI 就绪…'
    $t = 0
    while ($t -lt 60 -and -not (PortUp $port)) { Start-Sleep -Milliseconds 500; $t++ }
    if (-not (PortUp $port)) {
      Msg "NapCat 起来了但 WebUI 端口 $port 还是不通。`n`n可以看看 logs\napcat.out.log 里的报错。"
      exit 1
    }
    Say "WebUI 已就绪（等了 $([math]::Round($t * 0.5, 1)) 秒）。"
  }
} else {
  Say "NapCat WebUI 已在监听 $port。"
}

# 3) 启动 Edge 应用模式窗口
$edge = @(
  (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
  (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe')
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

$url = "http://127.0.0.1:$port/webui?token=$token"
if ($DryRun) {
  Say "Edge: $(if ($edge) { $edge } else { '未安装（会退回到默认浏览器）' })"
  Say "地址: http://127.0.0.1:$port/webui?token=***"
  Say "配置目录: $profile"
  Say '(DryRun) 未真正打开窗口。'
  exit 0
}

New-Item -ItemType Directory -Path $profile -Force | Out-Null

if ($edge) {
  Say "正在打开窗口：$url"
  Start-Process -FilePath $edge -ArgumentList @(
    "--app=$url",
    '--window-size=1180,840',
    "--user-data-dir=$profile",
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate'
  ) | Out-Null
} else {
  Say '没找到 Microsoft Edge，改用默认浏览器打开。'
  Start-Process $url | Out-Null
}
Say '完成。'
