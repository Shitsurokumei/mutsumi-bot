$log = 'M:\睦子米（2.1.0）\build.log'
New-Item -ItemType Directory -Force -Path 'M:\睦子米（2.1.0）' | Out-Null
"=== start $(Get-Date -Format 'HH:mm:ss') ===" | Out-File $log -Encoding UTF8
& powershell -NoProfile -ExecutionPolicy Bypass -File 'M:\睦子米\tools\build-payload.ps1' -OutDir 'M:\睦子米（2.1.0）' *>> $log
"=== payload done rc=$LASTEXITCODE $(Get-Date -Format 'HH:mm:ss') ===" | Out-File $log -Encoding UTF8 -Append
& powershell -NoProfile -ExecutionPolicy Bypass -File 'M:\睦子米\tools\build-update.ps1' -OutDir 'M:\睦子米（2.1.0）' *>> $log
"=== update done rc=$LASTEXITCODE $(Get-Date -Format 'HH:mm:ss') ===" | Out-File $log -Encoding UTF8 -Append
