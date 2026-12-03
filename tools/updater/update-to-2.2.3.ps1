# 睦子米 2.2.2 → 2.2.3 更新脚本
# 用法：把更新包解压到「睦子米安装目录」，双击 update-to-2.2.3.bat
# 做的事：停机器人 → 备份配置 → 覆盖程序与桌宠 → 补配置项 → 重启

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$root = $PSScriptRoot
$src = Join-Path $root '更新文件'
$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
$bak = Join-Path $root ("_备份\更新-$stamp")

function Say($s) { Write-Host $s }

Say '=========================================='
Say '  睦子米 2.2.2 → 2.2.3 更新'
Say ('  安装目录：' + $root)
Say '=========================================='

if (-not (Test-Path $src)) {
  Say '✗ 找不到「更新文件」目录：请把压缩包解压到安装目录根下（和 启动睦子米.bat 同级）'
  Read-Host '按回车退出'
  exit 1
}
if (-not (Test-Path (Join-Path $root 'knowledge-gateway.js'))) {
  Say '✗ 这里不像安装目录（没有 knowledge-gateway.js）'
  Read-Host '按回车退出'
  exit 1
}

# 1) 停机器人
Say ''
Say '[1/5] 停止正在运行的机器人…'
$p = Join-Path $root '停止睦子米.bat'
if (Test-Path $p) { try { & cmd /c "`"$p`"" | Out-Null } catch {} }
if (Test-Path (Join-Path $root 'stop-bot.ps1')) {
  try { & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'stop-bot.ps1') | Out-Null } catch {}
}
# 兜底：杀掉占着 6700 的 node
try {
  $pids = @((Get-NetTCPConnection -LocalPort 6700 -State Listen -ErrorAction SilentlyContinue).OwningProcess) | Where-Object { $_ }
  foreach ($id in $pids) { try { Stop-Process -Id $id -Force } catch {} }
} catch {}
Start-Sleep -Seconds 2

# 2) 备份配置与数据
Say '[2/5] 备份配置与数据…'
New-Item -ItemType Directory -Force -Path $bak | Out-Null
foreach ($x in @('config.yaml', 'version.json', 'panel-data', 'main-qq.txt', 'knowledge', 'plugins')) {
  $p = Join-Path $root $x
  if (Test-Path $p) { try { Copy-Item $p (Join-Path $bak $x) -Recurse -Force } catch {} }
}
Say ('  已备份到 ' + $bak)

# 3) 覆盖文件（不删东西，只覆盖/新增）
Say '[3/5] 覆盖程序与桌宠…'
$rc = Start-Process -FilePath 'robocopy.exe' -ArgumentList @(
  "`"$src`"", "`"$root`"", '/E', '/IS', '/NFL', '/NDL', '/NJH', '/NJS', '/R:1', '/W:1'
) -Wait -PassThru -NoNewWindow
$code = $rc.ExitCode
Say ('  robocopy 退出码 ' + $code + '（0-7 都算成功）')

# 4) 补配置项（不动用户的 API Key、称呼）
Say '[4/5] 检查配置…'
$cfg = Join-Path $root 'config.yaml'
if (-not (Test-Path $cfg) -and (Test-Path (Join-Path $root 'config.example.yaml'))) {
  Copy-Item (Join-Path $root 'config.example.yaml') $cfg
  Say '  没有 config.yaml，已由 config.example.yaml 生成（需要重新填 Key）'
}
if (Test-Path $cfg) {
  $t = [IO.File]::ReadAllText($cfg, [Text.Encoding]::UTF8)
  if ($t -notmatch '(?m)^models:') {
    $t = $t.TrimEnd() + @"


# --- 2.2.3 更新时补充：模型候选链（本地优先，API 兜底，缺哪个自动跳过）---
models:
  chat:
    chain: ["local:mutsumi-14b", "local:mutsumi-9b"]
  group:
    chain: ["local:mutsumi-9b", "local:mutsumi-14b"]

"@
    [IO.File]::WriteAllText($cfg, $t, (New-Object Text.UTF8Encoding($false)))
    Say '  已补充 models 候选链（只装 9B 也能跑）'
  } else {
    Say '  config.yaml 已有 models 段，保持不变'
  }
}

# 5) 收尾
Say '[5/5] 清理…'
if ($code -lt 8) {
  try { Remove-Item $src -Recurse -Force -ErrorAction SilentlyContinue } catch {}
  Say '  已删除临时目录「更新文件」'
}
$note = Join-Path $root '更新说明.txt'
if (Test-Path $note) { Say ('  更新说明：' + $note) }

Say ''
Say '✓ 更新完成。'
Say '  下一步：双击「启动睦子米.bat」；NapCat 需要重新扫码时去控制台「QQ 连接」页。'
Say '  桌宠：控制台「桌宠」页点「启动桌宠」（不会自动启动）。'
Say ('  如需回退：把 ' + $bak + ' 里的文件拷回去即可。')
Read-Host '按回车退出'
