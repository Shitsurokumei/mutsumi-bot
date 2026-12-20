# 一键出包：安装程序 + payload.zip（不含模型） + models.zip（本地模型）
# 产物结构：
#   M:\睦子米（2.2.4）\
#     安装程序\  睦子米安装程序.exe  payload.zip  installer-manifest.json  payload.sha256
#     本地模型\  models.zip  models.sha256
# 用法：
#   powershell -File tools\build-all.ps1                 # 全部（含 28 GB 模型包，很慢）
#   powershell -File tools\build-all.ps1 -SkipModels      # 只出程序包（快速验证）
#   powershell -File tools\build-all.ps1 -OnlyInstaller   # 只重编译安装器 exe
param(
  [string]$OutRoot = 'M:\睦子米（2.3.0）',
  [switch]$SkipModels,
  [switch]$SkipPayload,
  [switch]$OnlyInstaller
)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$root = Split-Path -Parent $PSScriptRoot
$inst = Join-Path $OutRoot '安装程序'
$mdl = Join-Path $OutRoot '本地模型'
New-Item -ItemType Directory -Force -Path $inst, $mdl | Out-Null

function Step($m) { Write-Output ('==== ' + $m) }
$t0 = Get-Date

Step '1/4 编译安装器 exe'
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'tools\installer\build.ps1') -Out (Join-Path $inst '睦子米安装程序.exe')
if ($LASTEXITCODE -ne 0) { throw '安装器编译失败' }
if (-not $SkipPayload -and -not $OnlyInstaller) {
  Step '2/4 打包 payload.zip（程序 + 素材 + 语音 + 桌宠，不含模型）'
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'tools\build-payload.ps1') -OutDir $inst | ForEach-Object { Write-Output $_ }
  if ($LASTEXITCODE -ne 0) { throw 'payload 打包失败' }

  Step '3/4 计算 payload SHA256'
  $h = (Get-FileHash (Join-Path $inst 'payload.zip') -Algorithm SHA256).Hash
  [IO.File]::WriteAllText((Join-Path $inst 'payload.sha256'), ("$h  payload.zip`r`n"), (New-Object Text.UTF8Encoding($false)))
  Write-Output ("payload SHA256: " + $h)
  if (Test-Path (Join-Path $inst 'voice.zip')) {
    $hv = (Get-FileHash (Join-Path $inst 'voice.zip') -Algorithm SHA256).Hash
    [IO.File]::WriteAllText((Join-Path $inst 'voice.sha256'), ("$hv  voice.zip`r`n"), (New-Object Text.UTF8Encoding($false)))
    Write-Output ("voice SHA256: " + $hv)
  }
}
if (-not $SkipModels -and -not $OnlyInstaller) {
  Step '4/4 打包 models.zip（本地模型，约 28 GB）'
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'tools\build-models.ps1') -OutDir $mdl | ForEach-Object { Write-Output $_ }
  if ($LASTEXITCODE -ne 0) { throw '模型包打包失败' }
}

Write-Output ''
Write-Output ('完成，用时 ' + [math]::Round(((Get-Date) - $t0).TotalMinutes, 1) + ' 分钟')
Get-ChildItem $inst | Select-Object Name, @{ n = 'MB'; e = { [math]::Round($_.Length / 1MB, 1) } } | Format-Table -AutoSize | Out-String | Write-Output
Get-ChildItem $mdl | Select-Object Name, @{ n = 'MB'; e = { [math]::Round($_.Length / 1MB, 1) } } | Format-Table -AutoSize | Out-String | Write-Output
