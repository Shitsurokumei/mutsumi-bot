# ============================================================
#  睦子米 本地模型还原脚本
#  把 GitHub Release 下载的分段文件拼回去，装进 Ollama 与机器人目录。
#
#  用法（最简单）：把本脚本和下载的所有分段放在同一个文件夹，双击「还原模型.bat」
#  或：powershell -ExecutionPolicy Bypass -File restore-models.ps1
#      可选参数：-AssetsDir <分段所在目录>  -ModelsDir <Ollama 模型目录>  -BotDir <睦子米安装目录>
# ============================================================
param(
    [string]$AssetsDir = $PSScriptRoot,
    [string]$ModelsDir = '',
    [string]$BotDir = ''
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

function Say($m) { Write-Host ('  ' + $m) }
function Ok($m)  { Write-Host ('  [OK] ' + $m) -ForegroundColor Green }
function Warn($m){ Write-Host ('  [注意] ' + $m) -ForegroundColor Yellow }
function Err($m) { Write-Host ('  [错误] ' + $m) -ForegroundColor Red }

Write-Host ''
Write-Host '  睦子米 · 本地模型还原' -ForegroundColor White
Write-Host '  ==================================================' -ForegroundColor DarkGray

if (-not $ModelsDir) {
    if ($env:OLLAMA_MODELS) { $ModelsDir = $env:OLLAMA_MODELS }
    else { $ModelsDir = Join-Path $env:USERPROFILE '.ollama\models' }
}
Say ('分段目录：' + $AssetsDir)
Say ('Ollama 模型目录：' + $ModelsDir)

$blobs = Join-Path $ModelsDir 'blobs'
New-Item -ItemType Directory -Path $blobs -Force | Out-Null

# 拼接若干分段 -> 目标文件
function Join-Parts([string]$pattern, [string]$target, [string]$expectSha) {
    $parts = @(Get-ChildItem -Path (Join-Path $AssetsDir $pattern) -ErrorAction SilentlyContinue | Sort-Object Name)
    if ($parts.Count -eq 0) {
        Err ('找不到分段：' + $pattern + '（请把 Release 里的分段文件都下载到 ' + $AssetsDir + '）')
        return $false
    }
    $size = ($parts | Measure-Object Length -Sum).Sum
    Say ('拼接 ' + $pattern + '（' + $parts.Count + ' 段，' + [math]::Round($size / 1GB, 2) + ' GB）…')
    if (Test-Path $target) {
        $existing = (Get-FileHash -Path $target -Algorithm SHA256).Hash.ToLower()
        if ($existing -eq $expectSha) { Ok ((Split-Path $target -Leaf) + ' 已经存在且校验通过，跳过拼接'); return $true }
    }
    $tmp = $target + '.joining'
    $out = [IO.File]::Create($tmp)
    try {
        foreach ($p in $parts) {
            $in = [IO.File]::OpenRead($p.FullName)
            try { $in.CopyTo($out, 8MB) } finally { $in.Close() }
        }
    } finally { $out.Close() }
    $got = (Get-FileHash -Path $tmp -Algorithm SHA256).Hash.ToLower()
    if ($got -ne $expectSha) {
        Err ('SHA256 校验失败：' + (Split-Path $target -Leaf) + '，分段可能有损坏，请重新下载')
        Remove-Item $tmp -Force -ErrorAction SilentlyContinue
        return $false
    }
    Move-Item -Path $tmp -Destination $target -Force
    Ok ((Split-Path $target -Leaf) + ' 拼接完成，校验通过')
    return $true
}

$ok14 = Join-Parts 'mutsumi-14b.gguf.part*' (Join-Path $blobs 'sha256-6e9f90f02bb3b39b59e81916e8cfce9deb45aeaeb9a54a5be4414486b907dc1e') '6e9f90f02bb3b39b59e81916e8cfce9deb45aeaeb9a54a5be4414486b907dc1e'
$ok9  = Join-Parts 'mutsumi-9b.gguf.part*'  (Join-Path $blobs 'sha256-9ed9ba1142e2ae3b2bfd05d5eb4f94c60cf4cb767e435e6bc4ec3fefb3c8f8f4') '9ed9ba1142e2ae3b2bfd05d5eb4f94c60cf4cb767e435e6bc4ec3fefb3c8f8f4'

# 元数据：manifest + 小 blob
$mzip = Join-Path $AssetsDir 'mutsumi-models-meta.zip'
if (Test-Path $mzip) {
    $metaTmp = Join-Path $env:TEMP ('mutsumi-meta-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    Expand-Archive -Path $mzip -DestinationPath $metaTmp -Force
    if (Test-Path (Join-Path $metaTmp 'blobs')) {
        Copy-Item (Join-Path $metaTmp 'blobs\*') $blobs -Force
    }
    foreach ($sub in @('manifests', 'manifests-v2')) {
        $src = Join-Path $metaTmp $sub
        if (Test-Path $src) {
            $dst = Join-Path $ModelsDir $sub
            New-Item -ItemType Directory -Path $dst -Force | Out-Null
            Copy-Item (Join-Path $src '*') $dst -Recurse -Force
        }
    }
    Remove-Item $metaTmp -Recurse -Force -ErrorAction SilentlyContinue
    Ok '模型元数据（manifest）已写入'
} else {
    Warn '没有 mutsumi-models-meta.zip：模型文件就位了，但 Ollama 还认不出来，请把它一起下载'
}

# 语音模型
$vparts = @(Get-ChildItem -Path (Join-Path $AssetsDir 'mutsumi-voice-models.zip.part*') -ErrorAction SilentlyContinue | Sort-Object Name)
if ($vparts.Count -gt 0) {
    if (-not $BotDir) {
        Write-Host ''
        $BotDir = Read-Host '  输入睦子米安装目录来还原语音模型（例如 D:\睦子米；直接回车跳过）'
    }
    $BotDir = $BotDir.Trim().Trim('"').TrimEnd('\')
    if ($BotDir -and (Test-Path (Join-Path $BotDir 'tts'))) {
        Say '拼接语音模型…'
        $vzip = Join-Path $AssetsDir 'mutsumi-voice-models.zip'
        if (-not (Test-Path $vzip)) {
            $out = [IO.File]::Create($vzip)
            try {
                foreach ($p in $vparts) {
                    $in = [IO.File]::OpenRead($p.FullName)
                    try { $in.CopyTo($out, 8MB) } finally { $in.Close() }
                }
            } finally { $out.Close() }
        }
        Say ('解压到 ' + $BotDir + ' …')
        Expand-Archive -Path $vzip -DestinationPath $BotDir -Force
        Ok '语音模型已解压（GPT / SoVITS 权重、预训练、whisper、参考音频）'
    } elseif ($BotDir) {
        Err ('目录不对：' + $BotDir + ' 下没有 tts 目录，语音模型未还原')
    } else {
        Warn '已跳过语音模型'
    }
} else {
    Warn '没有找到语音模型分段（mutsumi-voice-models.zip.part*），已跳过'
}

Write-Host ''
if ($ok14 -or $ok9) {
    Ok 'Ollama 模型就位。请先退出右下角 Ollama 再重新打开（或执行: taskkill /im ollama.exe /f），然后运行: ollama list'
    Say '应该能看到 mutsumi-14b 和/或 mutsumi-9b'
}
Write-Host ''
Read-Host '按回车退出' | Out-Null
