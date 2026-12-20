# 生成本地模型包 models.zip（安装器按勾选从这里取模型）
#   · 内容：models/blobs/* + models/manifests*/ + models/metadata/
#   · 默认输出到 M:\睦子米（2.2.4）\本地模型\ ，安装程序放在隔壁「安装程序」文件夹
#   · 用法：
#       powershell -File tools\build-models.ps1 -DryRun      # 只统计
#       powershell -File tools\build-models.ps1              # 真打包（约 28 GB，很慢）
param(
  [string]$OutDir = 'M:\睦子米（2.3.0）\本地模型',
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$src = 'M:\睦子米'
$base = Join-Path $src 'models'
$zipPath = Join-Path $OutDir 'models.zip'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem

if (-not (Test-Path $base)) { throw "找不到模型目录：$base" }

# ---------------- 收集条目 ----------------
$entries = @()   # @{ abs; entry }

# 1) blobs（42 个，约 28 GB）
$blobDir = Join-Path $base 'blobs'
if (Test-Path $blobDir) {
  Get-ChildItem $blobDir -File | ForEach-Object {
    $entries += [pscustomobject]@{ abs = $_.FullName; entry = 'models/blobs/' + $_.Name; size = $_.Length }
  }
}

# 2) manifests / metadata（很小，但 Ollama 必须有）
foreach ($d in @('manifests-v2', 'manifests', 'metadata')) {
  $p = Join-Path $base $d
  if (-not (Test-Path $p)) { continue }
  Get-ChildItem $p -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($p.Length + 1) -replace '\\', '/'
    $entries += [pscustomobject]@{ abs = $_.FullName; entry = 'models/' + $d + '/' + $rel; size = $_.Length }
  }
}

$totalBytes = ($entries | Measure-Object -Property size -Sum).Sum
Write-Output ("待打包 {0} 个文件 / {1:N1} GB → {2}" -f $entries.Count, ($totalBytes / 1GB), $zipPath)

if ($DryRun) {
  $entries | Sort-Object size -Descending | Select-Object -First 10 entry, @{ n = 'GB'; e = { [math]::Round($_.size / 1GB, 2) } } |
    Format-Table -AutoSize | Out-String | Write-Output
  Write-Output '(DryRun) 未写文件。'
  exit 0
}

# ---------------- 写 zip ----------------
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
$zip = [IO.Compression.ZipFile]::Open($zipPath, 'Create')
$i = 0
$sw = [Diagnostics.Stopwatch]::StartNew()
try {
  foreach ($e in $entries) {
    $i++
    try {
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $zip, $e.abs, $e.entry, [IO.Compression.CompressionLevel]::NoCompression)
      Write-Output ("[{0}/{1}] {2}  ({3:N0} MB)" -f $i, $entries.Count, $e.entry, ($e.size / 1MB))
    } catch {
      Write-Warning ("打包失败 {0}: {1}" -f $e.entry, $_.Exception.Message)
    }
  }
} finally {
  $zip.Dispose()
}

$mb = [math]::Round((Get-Item $zipPath).Length / 1MB, 1)
Write-Output ("模型包完成：{0}（{1:N1} MB，用时 {2:N1} 分钟）" -f $zipPath, $mb, $sw.Elapsed.TotalMinutes)

# ---------------- 校验文件 ----------------
Write-Output '计算 SHA256（28 GB，约 1-3 分钟）…'
$h = (Get-FileHash $zipPath -Algorithm SHA256).Hash
$line = "$h  models.zip"
[IO.File]::WriteAllText((Join-Path $OutDir 'models.sha256'), $line + "`r`n", (New-Object Text.UTF8Encoding($false)))
Write-Output ("SHA256: {0}" -f $h)
