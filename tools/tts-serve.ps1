param([switch]$Stop)

# TTS service helper (GPT-SoVITS api_v2 on 9880, CPU inference)
# start: tools\tts-serve.ps1        stop: tools\tts-serve.ps1 -Stop

$root = Split-Path -Parent $PSScriptRoot
$tts = Join-Path $root 'tts'
$py = Join-Path $tts 'runtime\python.exe'
$port = 9880

function Test-Port {
    try { return [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) } catch { return $false }
}

if ($Stop) {
    $killed = 0
    try {
        $pids = @((Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue).OwningProcess) | Select-Object -Unique
        foreach ($p in $pids) {
            if ($p) { try { Stop-Process -Id $p -Force -ErrorAction Stop; $killed++ } catch {} }
        }
    } catch {}
    Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*api_v2.py*' } |
        ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force; $killed++ } catch {} }
    Write-Host ('  tts stopped, killed ' + $killed)
    return
}

if (Test-Port) { Write-Host '  tts already listening on 9880'; return }
if (-not (Test-Path $py)) { Write-Host ('  tts runtime not found: ' + $py); return }

# 清掉外部 shell 可能带来的 PYTHONUTF8：部分 .pth 文件不是 UTF-8，带上它 python 启动会直接崩
Remove-Item Env:PYTHONUTF8 -ErrorAction SilentlyContinue
$env:PYTHONIOENCODING = 'utf-8'
Start-Process -FilePath $py `
    -ArgumentList 'api_v2.py', '-a', '127.0.0.1', '-p', "$port", '-c', 'GPT_SoVITS/configs/tts_infer.yaml' `
    -WorkingDirectory $tts -WindowStyle Hidden | Out-Null

$sw = [Diagnostics.Stopwatch]::StartNew()
while ($sw.Elapsed.TotalSeconds -lt 120) {
    Start-Sleep -Milliseconds 500
    if (Test-Port) { Write-Host ('  tts ready (' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + 's)'); return }
}
Write-Host '  tts not ready (timeout 120s)'
