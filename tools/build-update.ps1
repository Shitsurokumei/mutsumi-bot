# 生成 2.0.2 → 2.1.0 更新包（只含程序 + 素材，不含模型/语音/NapCat）
# 用法：powershell -File tools\build-update.ps1 [-OutDir "M:\睦子米（2.1.0）"]
param(
  [string]$OutDir = 'M:\睦子米（2.1.0）'
)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$src = 'M:\睦子米'
$zipPath = Join-Path $OutDir '睦子米-2.0.2-to-2.1.0-更新包.zip'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem

if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
$zip = [IO.Compression.ZipFile]::Open($zipPath, 'Create')
$added = 0
$seen = New-Object 'System.Collections.Generic.HashSet[string]'

function Skip($f) {
  if ($f.Name -like '*.bak*') { return $true }
  if ($f.Extension -eq '.log') { return $true }
  if ($f.FullName -match '\\app\\_build\\') { return $true }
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

# ---- 更新文件（解压后落在安装目录的 更新文件\ 下）----
foreach ($d in 'knowledge', 'plugins', 'panel', 'app', 'node_modules') {
  AddDir (Join-Path $src $d) ('更新文件/' + $d)
}
AddDir (Join-Path $src 'tools') '更新文件/tools' '\\tools\\_历史\\'   # ffmpeg 要带上（2.0.2 用户就是缺它才拼不出九宫格）
AddDir (Join-Path $src '素材库') '更新文件/素材库'
foreach ($d in '若叶睦头像') { AddDir (Join-Path $src $d) ('更新文件/' + $d) }

$ROOT_ALLOW = @('.js', '.ps1', '.bat', '.json', '.yaml', '.ico', '.jpg', '.txt', '.md')
Get-ChildItem $src -File | Where-Object {
  $_.Extension -in $ROOT_ALLOW -and -not (Skip $_) -and
  $_.Name -notmatch '^(PROGRESS-|backend\.txt$|package-lock\.json$|config\.yaml$)' -and
  $_.Name -notmatch '^(main-qq\.txt|main-name\.txt|memory-path\.txt)$'
} | ForEach-Object { AddFile $_.FullName ('更新文件/' + $_.Name) }

# ---- 更新器 ----
$upd = Join-Path $src 'tools\updater'
foreach ($f in 'update-to-2.1.0.ps1', 'update-to-2.1.0.bat', '更新说明.txt') {
  $p = Join-Path $upd $f
  if (Test-Path $p) { AddFile $p $f } else { Write-Warning ('缺少更新器文件：' + $f) }
}

$zip.Dispose()
$mb = [math]::Round((Get-Item $zipPath).Length / 1MB, 1)
Write-Output ("更新包：{0}（{1:N1} MB，条目 {2}）" -f $zipPath, $mb, $added)
