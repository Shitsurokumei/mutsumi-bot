# 睦子米控制台 · 独立窗口启动器
#   · 用 Microsoft Edge 的应用模式（--app）打开，没有地址栏和标签页，
#     在任务栏里是单独的一个程序窗口，图标用 睦.ico
#   · 用独立配置目录 panel-data\app-profile，不跟日常浏览器混在一起
#   · 面板宿主（6702）没在跑会先拉起来；机器人没在跑也会拉起来
# 用法：双击 M:\睦子米\睦子米控制台.bat
#       或 powershell -NoProfile -ExecutionPolicy Bypass -File tools\open-panel.ps1
#       只检查不启动：... -File tools\open-panel.ps1 -DryRun
param([switch]$DryRun)

try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$root = Split-Path -Parent $PSScriptRoot
$profile = Join-Path $root 'panel-data\app-profile'

# 优先用安装包自带的 Node（NapCat\node.exe），没装 Node 的机器也能拉起控制台
$node = Join-Path $root 'node.exe'
if (-not (Test-Path $node)) { $node = Join-Path $root 'NapCat\node.exe' }
if (-not (Test-Path $node)) { $node = 'node.exe' }

function Say($m) { Write-Output $m }
function PortUp($p) {
  try { return [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) } catch { return $false }
}
function Msg($text) {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($text, '睦子米 · 控制台', 'OK', 'Warning') | Out-Null
  } catch { Say $text }
}

# ---------- 1) 面板宿主 ----------
$panelProc = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match 'panel-host\.js' }
if (-not $panelProc -and -not (PortUp 6702)) {
  Say '面板没在跑，先启动它…'
  if (-not $DryRun) {
    Start-Process -FilePath $node -ArgumentList 'tools\panel-host.js' -WorkingDirectory $root -WindowStyle Hidden | Out-Null
    $t = 0
    while ($t -lt 20 -and -not (PortUp 6702)) { Start-Sleep -Milliseconds 400; $t++ }
    if (-not (PortUp 6702)) { Msg '控制台（6702）没能启动。可以手动运行 tools\panel-host.js 看报错。'; exit 1 }
  }
} else {
  Say '面板宿主已在运行。'
}

# ---------- 2) 机器人（网关没起就拉整套） ----------
if (-not (PortUp 6700)) {
  Say '机器人没在跑，先启动它…'
  if (-not $DryRun) {
    Start-Process -FilePath 'powershell' -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $root 'tools\bot-service.ps1') -WindowStyle Hidden | Out-Null
  }
} else {
  Say '机器人已在运行。'
}

# ---------- 3) 端口 ----------
$port = 6702
$pf = Join-Path $root 'panel-data\panel-port.txt'
if (Test-Path $pf) {
  $v = (Get-Content $pf -Raw -ErrorAction SilentlyContinue)
  if ($v -and $v.Trim()) { $port = $v.Trim() }
}
$url = "http://127.0.0.1:$port/"

# ---------- 4) 独立窗口 ----------
# 优先用 MyGo 原生桌面端（真正的应用程序）；没装才退回 Edge --app 网页壳
$deskApp = Join-Path $root 'desktop-app\睦子米.exe'
$edge = @(
  (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
  (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe')
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if ($DryRun) {
  Say "面板: $url"
  Say "桌面端: $(if (Test-Path $deskApp) { $deskApp } else { '未找到，将用 Edge 独立窗口' })"
  Say "Edge: $(if ($edge) { $edge } else { '未安装，会退回默认浏览器' })"
  Say "配置目录: $profile"
  Say '(DryRun) 未真正打开窗口。'
  exit 0
}

if (Test-Path $deskApp) {
  Say "正在打开原生桌面端：$deskApp"
  Start-Process -FilePath $deskApp | Out-Null
  Say '完成。'
  exit 0
}

if ($edge) {
  New-Item -ItemType Directory -Path $profile -Force | Out-Null
  Say "正在打开独立窗口：$url"
  Start-Process -FilePath $edge -ArgumentList @(
    "--app=$url",
    '--window-size=1280,860',
    '--window-position=110,60',
    "--user-data-dir=$profile",
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-crash-restore-bubble',
    '--disable-features=Translate,msEdgeSplitScreen'
  ) | Out-Null
} else {
  Say '没找到 Microsoft Edge，改用默认浏览器打开（会是普通标签页）。'
  Start-Process $url | Out-Null
}
Say '完成。'
