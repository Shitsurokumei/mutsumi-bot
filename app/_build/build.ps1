# 重新编译睦子米.exe（不需要 .NET SDK，用系统自带的 .NET Framework 4.8 编译器）
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File app\_build\build.ps1
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$app = Split-Path -Parent $PSScriptRoot          # M:\睦子米\app
$root = Split-Path -Parent $app                  # M:\睦子米
$pkg = Join-Path $PSScriptRoot 'pkg'
$ver = '1.0.4370.26'

# 1) 依赖（没就下载，下载一次后可以留着）
if (-not (Test-Path (Join-Path $pkg 'lib\net462\Microsoft.Web.WebView2.Core.dll'))) {
  Write-Output "下载 WebView2 NuGet $ver …"
  $nupkg = Join-Path $PSScriptRoot 'wv2.nupkg'
  Invoke-WebRequest -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$ver/microsoft.web.webview2.$ver.nupkg" -OutFile $nupkg -UseBasicParsing
  $zip = Join-Path $PSScriptRoot 'wv2.zip'
  Copy-Item $nupkg $zip -Force
  if (Test-Path $pkg) { Remove-Item $pkg -Recurse -Force }
  Expand-Archive -Path $zip -DestinationPath $pkg -Force
  Remove-Item $nupkg, $zip -Force -ErrorAction SilentlyContinue
}

Copy-Item (Join-Path $pkg 'lib\net462\Microsoft.Web.WebView2.Core.dll') $app -Force
Copy-Item (Join-Path $pkg 'lib\net462\Microsoft.Web.WebView2.WinForms.dll') $app -Force
Copy-Item (Join-Path $pkg 'runtimes\win-x64\native\WebView2Loader.dll') $app -Force

# 2) 编译
$src = Join-Path $PSScriptRoot 'Program.cs'
$txt = [IO.File]::ReadAllText($src, [Text.Encoding]::UTF8)
[IO.File]::WriteAllText($src, $txt, (New-Object Text.UTF8Encoding($true)))   # 确保 BOM，中文才不会乱

$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "找不到 csc.exe：$csc" }

$out = Join-Path $app '睦子米.exe'
& $csc /nologo /target:winexe /platform:x64 /optimize+ `
  "/out:$out" `
  "/win32icon:$root\睦.ico" `
  /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll `
  "/r:$app\Microsoft.Web.WebView2.Core.dll" `
  "/r:$app\Microsoft.Web.WebView2.WinForms.dll" `
  $src

if ($LASTEXITCODE -ne 0) { throw "编译失败（exit $LASTEXITCODE）" }
Write-Output ("编译完成: {0}  {1:N0} 字节" -f $out, (Get-Item $out).Length)
