# ============================================================
#  把本机已安装的 Ollama 拷进 tools\ollama，供打包使用
#  · 只拷贝程序本身（约 3.4 GB，含 CUDA 运行库），不碰模型
#  · 已存在则跳过（-Force 重拷）
#  用法：powershell -File tools\prepare-ollama.ps1 [-Force]
# ============================================================
param([switch]$Force)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$ROOT = Split-Path -Parent $PSScriptRoot
$DST  = Join-Path $ROOT 'tools\ollama'

# 依次找常见安装位置
$cands = @(
  (Join-Path $env:LOCALAPPDATA 'Programs\Ollama'),
  'C:\Program Files\Ollama',
  (Join-Path $PSScriptRoot 'ollama')
) | Where-Object { $_ -and (Test-Path $_) }

if (-not $cands -or -not $cands.Count) {
  Write-Host '没找到已安装的 Ollama。请先装官方版，或手动把它拷到 tools\ollama\。' -ForegroundColor Yellow
  exit 1
}
$SRC = $cands[0]
Write-Host ("源：{0}" -f $SRC) -ForegroundColor Cyan

if ((Test-Path $DST) -and -not $Force) {
  $mb = [math]::Round(((Get-ChildItem $DST -Recurse -File | Measure-Object Length -Sum).Sum)/1MB, 1)
  Write-Host ("已存在 tools\ollama（{0} MB），跳过。需要重拷加 -Force" -f $mb) -ForegroundColor Green
  exit 0
}

if ($Force -and (Test-Path $DST)) { Remove-Item $DST -Recurse -Force }
New-Item -ItemType Directory -Force -Path $DST | Out-Null

# 排除：日志、崩溃转储、用户模型目录（模型由我们自己的 models\ 管理）
$skipDir = @('logs', 'models', 'blobs', 'manifests')
$skipExt = @('.log', '.dmp', '.bak')

$copied = 0; $bytes = 0
Get-ChildItem $SRC -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object {
  $rel = $_.FullName.Substring($SRC.Length).TrimStart('\')
  $top = ($rel -split '\\')[0]
  if ($skipDir -contains $top) { return }
  if ($skipExt -contains $_.Extension.ToLower()) { return }
  $dstFile = Join-Path $DST $rel
  New-Item -ItemType Directory -Force -Path (Split-Path $dstFile -Parent) | Out-Null
  Copy-Item $_.FullName $dstFile -Force
  $copied++; $bytes += $_.Length
}

Write-Host ("已拷贝 {0} 个文件，{1} MB → {2}" -f $copied, [math]::Round($bytes/1MB,1), $DST) -ForegroundColor Green
$exe = Join-Path $DST 'ollama.exe'
if (Test-Path $exe) {
  try { $v = (& $exe --version) 2>&1 | Select-Object -First 1; Write-Host ("版本：{0}" -f $v) } catch {}
} else {
  Write-Host '注意：目标目录里没有 ollama.exe，请检查源目录结构。' -ForegroundColor Yellow
}
