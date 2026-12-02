# 启动桌宠（Electron 透明窗口）
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File tools\start-pet.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$app = Join-Path $root 'pet-electron'
$exe = Join-Path $app 'node_modules\electron\dist\electron.exe'

if (-not (Test-Path $exe)) {
  Write-Host '没找到 electron，请先运行：cd pet-electron; npm install' -ForegroundColor Yellow
  exit 1
}
if (Get-Process electron -ErrorAction SilentlyContinue) {
  Write-Host '桌宠已经在跑了（托盘图标）'
  exit 0
}
Start-Process -FilePath $exe -ArgumentList @("`"$app`"") -WorkingDirectory $app -WindowStyle Hidden
Write-Host '桌宠已启动（托盘里可以显示/隐藏、穿透、退出）'
