# 打包守护：等全量包 + 更新包都完成，弹通知并写结果
$log = 'M:\睦子米（2.1.0）\build.log'
$zipFull = 'M:\睦子米（2.1.0）\payload.zip'
$zipUpd = 'M:\睦子米（2.1.0）\睦子米-2.0.2-to-2.1.0-更新包.zip'
$status = 'M:\睦子米（2.1.0）\BUILD-STATUS.txt'

for ($i = 0; $i -lt 240; $i++) {
    $done = $false
    try {
        $t = if (Test-Path $log) { Get-Content $log -Raw -Encoding UTF8 } else { '' }
        if ($t -match 'update done rc=') { $done = $true }
    } catch {}
    if ($done) { break }
    Start-Sleep -Seconds 20
}

$full = if (Test-Path $zipFull) { [math]::Round((Get-Item $zipFull).Length / 1GB, 2) } else { 0 }
$upd = if (Test-Path $zipUpd) { [math]::Round((Get-Item $zipUpd).Length / 1MB, 1) } else { 0 }
$tail = if (Test-Path $log) { Get-Content $log -Encoding UTF8 -Tail 6 } else { @('no log') }

$msg = @(
    "全量包: $full GB",
    "更新包: $upd MB",
    '',
    $tail
) -join "`r`n"
$msg | Out-File $status -Encoding UTF8

$title = '睦子米 · 打包完成'
$text = "全量包 $full GB；更新包 $upd MB。详情见 BUILD-STATUS.txt"
Start-Process powershell -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','M:\睦子米\tools\notify.ps1','-Title',$title,'-Text',$text -WindowStyle Hidden
