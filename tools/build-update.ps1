# 生成 2.2.2 → 2.2.3 更新包（程序 + 桌宠；不含模型 / 语音 / NapCat / 素材库）
# 用法：powershell -File tools\build-update.ps1 [-OutDir "M:\睦子米（2.2.3）"]
param(
  [string]$OutDir = 'M:\睦子米（2.2.3）'
)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$src = 'M:\睦子米'
$zipPath = Join-Path $OutDir '睦子米-2.2.2-to-2.2.3-更新包.zip'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem

if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
$zip = [IO.Compression.ZipFile]::Open($zipPath, 'Create')
$script:added = 0
$seen = New-Object 'System.Collections.Generic.HashSet[string]'

function Skip($f) {
  if ($f.Name -like '*.bak*') { return $true }
  if ($f.Extension -eq '.log') { return $true }
  return $false
}

function AddFile($path, $entry) {
  if ($seen.Contains($entry)) { return }
  try {
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $path, $entry, [IO.Compression.CompressionLevel]::Fastest)
    [void]$seen.Add($entry)
    $script:added++
  } catch { Write-Warning ("跳过 " + $entry + "：" + $_.Exception.Message) }
}

function AddDir($abs, $prefix, $exclude = '') {
  if (-not (Test-Path $abs)) { Write-Warning ('缺少目录：' + $abs); return }
  Get-ChildItem $abs -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { -not (Skip $_) -and ($exclude -eq '' -or $_.FullName -notmatch $exclude) } |
    ForEach-Object {
      $rel = $_.FullName.Substring($abs.Length + 1) -replace '\\', '/'
      AddFile $_.FullName ($prefix + '/' + $rel)
    }
}

# ---- 程序代码（覆盖安装目录里的同名文件；素材库不动，2.1.0 已有）----
foreach ($d in 'knowledge', 'plugins', 'panel', 'app', 'node_modules') {
  $ex = if ($d -eq 'app') { '\\app\\(_build|pet-data|EBWebView|panel-data|logs)\\' }
        elseif ($d -eq 'panel') { '\\panel\\pet\\model(_nizima)?\\' }
        else { '' }
  AddDir (Join-Path $src $d) ('更新文件/' + $d) $ex
}
# tools：不带 ffmpeg（2.1.0 已有）、不带 live2d 工作副本、不带历史备份
AddDir (Join-Path $src 'tools') '更新文件/tools' '\\tools\\(_历史|ffmpeg|live2d)\\'
AddDir (Join-Path $src '若叶睦头像') '更新文件/若叶睦头像'

# ---- 桌宠：Electron 运行时 + 应用文件（Live2D 模型在 panel/pet/model，已随 panel 带上）----
$pet = Join-Path $src 'pet-electron'
foreach ($f in 'main.js', 'preload.js', 'package.json') {
  $p = Join-Path $pet $f
  if (Test-Path $p) { AddFile $p ('更新文件/pet-electron/' + $f) }
}
AddDir (Join-Path $pet 'node_modules\electron\dist') '更新文件/pet-electron/node_modules/electron/dist'

# ---- 根目录运行文件 ----
$ROOT_ALLOW = @('.js', '.ps1', '.bat', '.json', '.yaml', '.ico', '.jpg', '.txt', '.md')
Get-ChildItem $src -File | Where-Object {
  $_.Extension -in $ROOT_ALLOW -and -not (Skip $_) -and
  $_.Name -notmatch '^(PROGRESS-|backend\.txt$|package-lock\.json$|config\.yaml$)' -and
  $_.Name -notmatch '^(main-qq\.txt|main-name\.txt|memory-path\.txt)$'
} | ForEach-Object { AddFile $_.FullName ('更新文件/' + $_.Name) }

# ---- 更新器与说明（放在压缩包根目录）----
$upd = Join-Path $src 'tools\updater'
foreach ($f in 'update-to-2.2.3.ps1', 'update-to-2.2.3.bat', '更新说明.txt') {
  $p = Join-Path $upd $f
  if (Test-Path $p) { AddFile $p $f } else { Write-Warning ('缺少更新器文件：' + $f) }
}

$zip.Dispose()
$mb = [math]::Round((Get-Item $zipPath).Length / 1MB, 1)
Write-Output ("更新包：{0}（{1:N1} MB，条目 {2}）" -f $zipPath, $mb, $added)
