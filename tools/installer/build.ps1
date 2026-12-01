# Build the installer exe (WinForms, .NET Framework 4 / csc).
#   powershell -File tools\installer\build.ps1            -> M:\睦子米（2.0.2）\_build\installer-test.exe
#   powershell -File tools\installer\build.ps1 -Out xxx.exe
param(
  [string]$Out = ''
)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$root = Split-Path (Split-Path $here -Parent) -Parent
$src  = Join-Path $here 'Installer.cs'
$icon = Join-Path $root '睦.ico'
$csc  = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'

if (-not $Out) {
  $dir = Join-Path 'M:\睦子米（2.0.2）' '_build'
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $Out = Join-Path $dir 'installer-test.exe'
}
if (-not (Test-Path $csc)) { throw "csc.exe not found: $csc" }
if (-not (Test-Path $src)) { throw "Installer.cs not found: $src" }

$refs = @(
  'System.Windows.Forms.dll','System.Drawing.dll','System.Web.Extensions.dll',
  'System.IO.Compression.dll','System.IO.Compression.FileSystem.dll'
) | ForEach-Object { '/r:' + $_ }

$args = @('/nologo','/target:winexe','/optimize+',('/out:' + $Out)) + $refs
if (Test-Path $icon) { $args += '/win32icon:' + $icon }
$args += $src

& $csc @args
if ($LASTEXITCODE -ne 0) { throw "compile failed: $LASTEXITCODE" }
Write-Output ("OK -> " + $Out + "  (" + [math]::Round((Get-Item $Out).Length/1KB) + " KB)")
