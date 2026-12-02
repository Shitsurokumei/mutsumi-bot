$h = (Get-FileHash 'M:\睦子米（2.1.0）\payload.zip' -Algorithm SHA256).Hash
$line = $h + '  payload.zip'
$line | Set-Content 'M:\睦子米（2.1.0）\payload.sha256' -Encoding ASCII
