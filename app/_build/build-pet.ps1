# 编译桌面桌宠 exe → app\睦子米桌宠.exe
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$app = Join-Path $root 'app'
$src = Join-Path $PSScriptRoot 'PetDesktop.cs'
$out = Join-Path $app '睦子米桌宠.exe'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'

if (-not (Test-Path $csc)) { throw "找不到 csc.exe" }

# 确保中文注释不乱码
$txt = [IO.File]::ReadAllText($src, [Text.Encoding]::UTF8)
[IO.File]::WriteAllText($src, $txt, (New-Object Text.UTF8Encoding($true)))

& $csc /nologo /target:winexe /platform:x64 /optimize+ `
  "/out:$out" `
  "/win32icon:$root\睦.ico" `
  "/win32manifest:$PSScriptRoot\pet.manifest" `
  /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll `
  "/r:$app\Microsoft.Web.WebView2.Core.dll" `
  "/r:$app\Microsoft.Web.WebView2.WinForms.dll" `
  $src

if ($LASTEXITCODE -ne 0) { throw "编译失败（exit $LASTEXITCODE）" }
Write-Output ("编译完成: {0}  {1:N0} 字节" -f $out, (Get-Item $out).Length)
