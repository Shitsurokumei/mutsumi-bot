# 桌面通知：QQ 掉线 / 登录失效时提醒用户（气球提示，不打断操作）
# 用法：powershell -File tools\notify.ps1 -Text "内容" [-Title 标题]
param(
    [string]$Title = '睦子米',
    [string]$Text = '有事情需要你看一下'
)

try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = [System.Drawing.SystemIcons]::Information
$icon.BalloonTipTitle = $Title
$icon.BalloonTipText = $Text
$icon.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Warning
$icon.Visible = $true
$icon.ShowBalloonTip(15000)
Start-Sleep -Seconds 16
$icon.Dispose()