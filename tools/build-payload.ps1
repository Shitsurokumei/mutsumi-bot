# 生成安装包载荷 + 安装清单（组件化，2.2.3）
#  · 组件：core（代码+NapCat+ffmpeg+Ollama+素材库图片）/ music（音乐）/ voice（TTS+ASR）/ imagegen（ComfyUI）/ 各模型
#  · 每样东西必须显式提到；想加东西就改下面的 $COMPONENTS，不要再靠"开发机碰巧有"
#  · 用法：
#      powershell -File tools\build-payload.ps1 -ManifestOnly     # 只出清单（快，用来核对）
#      powershell -File tools\build-payload.ps1 -DryRun           # 只统计每组件多少文件多少 MB
#      powershell -File tools\build-payload.ps1                   # 真打包（会写 payload.zip，很慢）
param(
  [string]$OutDir = 'M:\睦子米（2.3.0）\安装程序',
  [switch]$ManifestOnly,
  [switch]$DryRun,
  [switch]$AllModels,
  [switch]$IncludeModels      # 默认不把模型打进 payload；模型由 build-models.ps1 单独出 models.zip
)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$src   = 'M:\睦子米'
$base  = Join-Path $src 'models'
$zipPath = Join-Path $OutDir 'payload.zip'
$voiceZipPath = Join-Path $OutDir 'voice.zip'
$manPath = Join-Path $OutDir 'installer-manifest.json'
$version = '2.3.0'
Add-Type -AssemblyName System.IO.Compression.FileSystem
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# ---------------- 组件定义 ----------------
# 每个组件：id / 中文名 / 说明 / 默认勾选 / 允许的体积
$COMPONENTS = [ordered]@{
  core    = @{ label = '核心（必需）'; desc = '程序代码、NapCat(QQ 协议端)、ffmpeg、Ollama(精简)'; defaultOn = $true }
  photos  = @{ label = '素材图库';      desc = '素材库图片（个人 / 合影 / 表情包 / 若叶睦）'; defaultOn = $true }
  music   = @{ label = '音乐包';       desc = '素材库\音乐（MyGO!!!!! / Ave Mujica，49 首，仅熟人分发）'; defaultOn = $true }
  voice   = @{ label = '语音包';       desc = 'TTS(GPT-SoVITS) + ASR(faster-whisper) 运行时与权重'; defaultOn = $true }
  pet     = @{ label = '桌宠（Electron + Live2D）'; desc = '桌面透明挂件：Electron 运行时 + 若叶睦 Live2D 模型（约 240MB）'; defaultOn = $true }
}

$MODEL_INFO = [ordered]@{
  'mutsumi-9b'       = @{ purpose = '群聊/日常（默认） · 速度快、显存 6.4 GB'; component = 'models-base'; on = $true }
  'minicpm-v'        = @{ purpose = '识图 · 看懂别人发的图片'; component = 'models-base'; on = $true }
  'bge-m3'           = @{ purpose = '记忆检索 · 中文语义检索'; component = 'models-base'; on = $true }
  'mutsumi-14b'      = @{ purpose = '私聊主模型 · 质量最好，显存 9.8 GB'; component = 'models-14b'; on = $false }
  'qqbot-14b'        = @{ purpose = '旧版 14B · 与 mutsumi-14b 共用底模'; component = 'models-14b'; on = $false }
  'deepseek-r1/14b'  = @{ purpose = '基座 · 只有想自己派生模型才需要'; component = 'models-14b'; on = $false }
  'gemma4/12b'       = @{ purpose = '备用实验模型'; component = 'models-14b'; on = $false }
  'nomic-embed-text' = @{ purpose = '轻量向量模型（可替代 bge-m3）'; component = 'models-base'; on = $false }
}
$VRAM = @{
  'mutsumi-14b' = 9813; 'mutsumi-9b' = 6450; 'minicpm-v' = 5600; 'bge-m3' = 1400;
  'nomic-embed-text' = 700; 'qqbot-14b' = 9700; 'deepseek-r1/14b' = 9700; 'gemma4/12b' = 8400
}

# ---------------- 打包状态 ----------------
$script:added = 0
$script:seenEntry = New-Object 'System.Collections.Generic.HashSet[string]'
$script:entryComp = @{}   # 条目 → 组件
$script:entrySize = @{}   # 条目 → 字节数（去重后只记一次）

$zip = $null
$zipVoice = $null
if (-not $ManifestOnly -and -not $DryRun) {
  if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
  if (Test-Path $voiceZipPath) { Remove-Item $voiceZipPath -Force }
  $zip = [IO.Compression.ZipFile]::Open($zipPath, 'Create')
  # 语音包（TTS/ASR，~15 GB）单独成 voice.zip：在线安装器可单独勾选下载，不想要语音的用户省 15 GB
  $zipVoice = [IO.Compression.ZipFile]::Open($voiceZipPath, 'Create')
}

function SkipFile($f) {
  $n = $f.Name
  if ($n -like '*.bak*') { return $true }
  if ($f.Extension -eq '.log') { return $true }
  if ($f.Extension -eq '.pyc') { return $true }          # Python 字节码，装完自己会生成
  if ($f.FullName -match '\\app\\_build\\') { return $true }
  return $false
}

function AddFile($path, $entry, $component) {
  if ($script:seenEntry.Contains($entry)) { return }
  $fi = Get-Item $path
  $script:entryComp[$entry] = $component
  $script:entrySize[$entry] = $fi.Length
  if (-not $zip) { $script:seenEntry.Add($entry) | Out-Null; $script:added++; return }
  $targetZip = if ($component -eq 'voice' -and $zipVoice) { $zipVoice } else { $zip }
  try {
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($targetZip, $path, $entry, [IO.Compression.CompressionLevel]::Fastest)
    [void]$script:seenEntry.Add($entry)
    $script:added++
  } catch { Write-Warning ("打包失败 {0}: {1}" -f $entry, $_.Exception.Message) }
}

function AddDir($absDir, $entryPrefix, $component, $excludePattern = '') {
  if (-not (Test-Path $absDir)) { Write-Warning ("缺少目录，跳过：{0}" -f $absDir); return }
  Get-ChildItem $absDir -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object {
      -not (SkipFile $_) -and
      ($excludePattern -eq '' -or $_.FullName -notmatch $excludePattern)
    } |
    ForEach-Object {
      $rel = $_.FullName.Substring($absDir.Length + 1) -replace '\\', '/'
      AddFile $_.FullName ($entryPrefix + '/' + $rel) $component
    }
}

# ---------------- 1) core：代码 ----------------
# 各目录排除项：版权素材（Live2D）与运行时缓存绝不进包
$CORE_EXCLUDE = @{
  tools = '\\tools\\(_历史|ffmpeg|live2d)\\|\\(check-package\.ps1|_download-[^\\]*)$'
  panel = '\\panel\\pet\\model(_nizima)?\\'
  app   = '\\app\\(_build|pet-data|EBWebView|panel-data|logs)\\'
}
foreach ($dir in 'knowledge','plugins','tools','panel','app','node_modules','若叶睦头像') {
  $exclude = if ($CORE_EXCLUDE.ContainsKey($dir)) { $CORE_EXCLUDE[$dir] } else { '' }
  AddDir (Join-Path $src $dir) $dir 'core' $exclude
}
# ffmpeg（必需，九宫格/转码）
AddDir (Join-Path $src 'tools\ffmpeg') 'tools/ffmpeg' 'core'

# 根文件：只带运行需要的，别把 PROGRESS 之类带出去
$ROOT_ALLOW = @('.js','.ps1','.bat','.json','.yaml','.ico','.jpg','.txt','.md')
Get-ChildItem $src -File | Where-Object {
  $_.Extension -in $ROOT_ALLOW -and -not (SkipFile $_) -and
  $_.Name -notmatch '^(PROGRESS-|backend\.txt$|package-lock\.json$|main-qq\.txt$|main-name\.txt$|memory-path\.txt$)' -and
  $_.Name -ne 'config.yaml'      # 绝对不能把带 API Key 的真配置打进包
} | ForEach-Object { AddFile $_.FullName $_.Name 'core' }

# ---------------- 1.5) core：MyGo 原生桌面端（真正的应用程序，非 WebView 壳） ----------------
# 构建：cd desktop-app; go tool mygo build -platform windows/amd64  -> build\windows-amd64\睦子米.exe
$deskExe = Join-Path $src 'desktop-app\build\windows-amd64\睦子米.exe'
if (Test-Path $deskExe) {
  AddFile $deskExe 'desktop-app/睦子米.exe' 'core'
} else {
  Write-Warning '⚠ 缺少原生桌面端 exe（desktop-app\build\windows-amd64\睦子米.exe），装出来的只能退回网页控制台'
}

# ---------------- 2) core：NapCat（QQ 本体，必须） ----------------
$nc = Join-Path $src 'NapCat'
if (-not (Test-Path $nc)) {
  Write-Warning '⚠ NapCat 目录不存在！装出来的机器人连不上 QQ。请先补装 NapCat 再打包。'
} else {
  # logs/cache 与登录数据库（.db/.db-shm/.db-wal）一律不进包，换机器重新扫码；
  # config 里的 onebot11_<QQ>.json / webui.json 带开发者的 QQ 号与 token，绝不能随包出去
  AddDir $nc 'NapCat' 'core' "\\NapCat\\(logs|cache)\\|\.db(-shm|-wal)?$|\\napcat\\config\\(onebot11_|napcat_|napcat_protocol_|webui\.json)"
}

# ---------------- 2.5) pet：桌宠（Electron 运行时 + Live2D 模型） ----------------
$petRoot = Join-Path $src 'pet-electron'
if (Test-Path $petRoot) {
  foreach ($f in @('main.js','preload.js','package.json')) {
    $p = Join-Path $petRoot $f
    if (Test-Path $p) { AddFile $p ('pet-electron/' + $f) 'pet' }
  }
  # 只带 electron 的 dist（约 215MB）；@electron/get 等安装期依赖不需要
  $edist = Join-Path $petRoot 'node_modules\electron\dist'
  if (Test-Path $edist) { AddDir $edist 'pet-electron/node_modules/electron/dist' 'pet' }
  else { Write-Warning '⚠ 桌宠缺少 electron 运行时（pet-electron\node_modules\electron\dist），装上也起不来' }
} else {
  Write-Warning '⚠ 没有 pet-electron 目录，桌宠不会进包'
}
# Live2D 模型：版权素材，已确认随桌宠包分发
AddDir (Join-Path $src 'panel\pet\model') 'panel/pet/model' 'pet'

# ---------------- 3) core：Ollama 本体 ----------------
foreach ($cand in @((Join-Path $src 'ollama'), "$env:LOCALAPPDATA\Programs\Ollama")) {
  if (Test-Path (Join-Path $cand 'ollama.exe')) {
    # 只留 cuda_v12（老驱动也能用）+ vulkan；丢掉 cuda_v13 / rocm（AMD）—— 省约 2 GB
    AddDir $cand 'ollama' 'core' '\\lib\\ollama\\(rocm_|cuda_v13)'
    break
  }
}

# ---------------- 4) core：素材库图片（含个人/合影，按你的要求进包） ----------------
$libRoot = Join-Path $src '素材库'
if (Test-Path $libRoot) {
  Get-ChildItem $libRoot -Directory | Where-Object { $_.Name -notin @('音乐') } | ForEach-Object {
    AddDir $_.FullName ('素材库/' + $_.Name) 'photos'
  }
  foreach ($f in @('manifest.json','索引.md')) {
    $p = Join-Path $libRoot $f
    if (Test-Path $p) { AddFile $p ('素材库/' + $f) 'photos' }
  }
}

# ---------------- 5) music ----------------
AddDir (Join-Path $libRoot '音乐') '素材库/音乐' 'music'

# ---------------- 6) voice：TTS / ASR ----------------
foreach ($d in 'tts') {
  # 排除训练日志 / 旧 torch 备份(~orch) / torch 静态 lib / 训练用 sv 预训练，约省 9 GB
  AddDir (Join-Path $src $d) $d 'voice' '\\tts\\(logs\\|runtime\\Lib\\site-packages\\~orch\\|runtime\\Lib\\site-packages\\torch\\lib\\[^\\]+\.lib$|GPT_SoVITS\\pretrained_models\\sv\\)'
}

# ---------------- 7) 模型 ----------------
$models = @()
$seenModelId = @{}
foreach ($dir in @('manifests-v2','manifests')) {
  $root = Join-Path $base $dir
  if (-not (Test-Path $root)) { continue }
  foreach ($mf in Get-ChildItem $root -Recurse -File -ErrorAction SilentlyContinue) {
    try { $j = Get-Content $mf.FullName -Raw -Encoding UTF8 | ConvertFrom-Json } catch { continue }
    if (-not $j.layers) { continue }
    $rel = $mf.FullName.Substring($root.Length + 1) -replace '\\','/'
    $id = $rel -replace '^(ollama\.com|registry\.ollama\.ai)/library/','' -replace '/latest$',''
    if ($seenModelId.ContainsKey($id)) { continue }
    $seenModelId[$id] = $true

    $allDigests = @()
    if ($j.config -and $j.config.digest) { $allDigests += $j.config.digest }
    foreach ($l in $j.layers) { $allDigests += $l.digest }

    $blobNames = @(); $size = 0; $missing = 0
    foreach ($dg in $allDigests) {
      $bn = 'sha256-' + ($dg -replace 'sha256:','')
      $bp = Join-Path $base ('blobs\' + $bn)
      if (Test-Path $bp) { $blobNames += $bn; $size += (Get-Item $bp).Length } else { $missing++ }
    }
    if ($missing -gt 0) { Write-Warning ("模型 {0} 缺 {1} 个 blob，装上也加载不了" -f $id, $missing) }

    $info = $MODEL_INFO[$id]
    $comp = if ($info) { $info.component } else { 'models-base' }
    $vramVal = if ($VRAM.ContainsKey($id)) { $VRAM[$id] } else { [int]([math]::Round($size / 1MB * 1.12 + 500)) }

    $models += [pscustomobject]@{
      id        = $id
      vramMB    = $vramVal
      label     = $id
      purpose   = if ($info) { $info.purpose } else { '自定义模型' }
      sizeMB    = [math]::Round($size / 1MB, 0)
      defaultOn = if ($info) { [bool]$info.on } else { $false }
      component = $comp
      packaged  = $true
      manifest  = "models/$dir/$rel"
      blobs     = @($blobNames | ForEach-Object { [pscustomobject]@{ name = $_; mb = [math]::Round((Get-Item (Join-Path $base ('blobs\' + $_))).Length/1MB, 0) } })
    }
  }
}
$models = $models | Sort-Object -Property @{Expression={$_.sizeMB};Descending=$true}

# 每个模型：manifest + metadata + blobs
foreach ($m in $models) {
  $comp = $m.component
  AddFile (Join-Path $src ($m.manifest -replace '/','\')) $m.manifest $comp
  if ($IncludeModels) {
    foreach ($b in $m.blobs) {
      $bp = Join-Path $base ('blobs\' + $b.name)
      if (Test-Path $bp) { AddFile $bp ("models/blobs/" + $b.name) $comp }
    }
  }
}
if (-not $IncludeModels) {
  Write-Output '模型权重未进 payload（由 build-models.ps1 单独生成 models.zip）'
}
foreach ($dir in @('manifests-v2','manifests','metadata')) {
  $p = Join-Path $base $dir
  if (Test-Path $p) {
    Get-ChildItem $p -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object {
      $entry = 'models/' + $dir + '/' + ($_.FullName.Substring($p.Length + 1) -replace '\\','/')
      if (-not $script:seenEntry.Contains($entry)) { AddFile $_.FullName $entry 'models-base' }
    }
  }
}

# ---------------- 9) 世界观 / 知识包 ----------------
$kroot = Join-Path $src 'knowledge'
$bandFiles = @()
Get-ChildItem (Join-Path $kroot 'bands') -Filter *.md -ErrorAction SilentlyContinue | ForEach-Object { $bandFiles += "knowledge/bands/$($_.Name)" }
$worlds = @(
  [pscustomobject]@{ id='bd';     label='BanG Dream! 世界观'; desc='邦邦世界、角色关系、各乐队设定'; files=@('knowledge/bangdream-world.md','knowledge/relations.md','knowledge/bangdream-mini.md') + $bandFiles; defaultOn=$true },
  [pscustomobject]@{ id='bocchi'; label='孤独摇滚';            desc='后藤一里 / 结束乐队设定'; files=@('knowledge/bocchi.md'); defaultOn=$true },
  [pscustomobject]@{ id='gbc';    label='Girls Band Cry';      desc='井芹仁菜 / 刺刺设定'; files=@('knowledge/gbc.md'); defaultOn=$true },
  [pscustomobject]@{ id='kon';    label='轻音少女';            desc='平泽唯 / 放学后茶会设定'; files=@('knowledge/kon.md'); defaultOn=$true }
)

# ---------------- 10) 清单 ----------------
$agg = @{}
foreach ($e in $script:entryComp.Keys) {
  $c = $script:entryComp[$e]
  if (-not $agg.ContainsKey($c)) { $agg[$c] = @{ files = 0; bytes = [int64]0 } }
  $agg[$c].files++
  $agg[$c].bytes += [int64]$script:entrySize[$e]
}

$compOut = @()
foreach ($k in $COMPONENTS.Keys) {
  $a = if ($agg.ContainsKey($k)) { $agg[$k] } else { @{ files = 0; bytes = 0 } }
  $compOut += [pscustomobject]@{
    id = $k; label = $COMPONENTS[$k].label; desc = $COMPONENTS[$k].desc
    defaultOn = $COMPONENTS[$k].defaultOn
    fileCount = $a.files
    sizeMB = [math]::Round($a.bytes / 1MB, 1)
  }
}
foreach ($k in @('models-base','models-14b')) {
  $a = if ($agg.ContainsKey($k)) { $agg[$k] } else { @{ files = 0; bytes = 0 } }
  $label = if ($k -eq 'models-base') { '基础模型（9B + 识图 + 向量）' } else { '14B 模型组' }
  $compOut += [pscustomobject]@{
    id = $k; label = $label
    desc = if ($k -eq 'models-base') { '默认勾选；只装这一组也能跑（9B 回复 + 识图 + 记忆）' } else { '质量更好但占 9.8 GB 显存；与 9B 共用底模' }
    defaultOn = ($k -eq 'models-base')   # 9B 默认勾选；14B 进包但不默认勾（显存 9.8GB）
    fileCount = $a.files
    sizeMB = [math]::Round($a.bytes / 1MB, 1)
  }
}

# 模型不进 payload 时，组件体积仍要按模型实际大小显示（否则安装器会显示 0 MB）
if (-not $IncludeModels) {
  foreach ($k in @('models-base','models-14b')) {
    $set = @{}
    foreach ($m in $models) {
      if ($m.component -ne $k) { continue }
      foreach ($b in $m.blobs) { $set[$b.name] = $b.mb }
    }
    $sum = 0; foreach ($v in $set.Values) { $sum += $v }
    $node = $compOut | Where-Object { $_.id -eq $k } | Select-Object -First 1
    if ($node) { $node.sizeMB = [math]::Round($sum, 1); $node.fileCount = $set.Count }
  }
}

$manifest = [pscustomobject]@{
  version = $version
  builtAt = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
  components = $compOut
  models = $models
  worlds = $worlds
  core = @('knowledge/core.md','knowledge/README.md')
}
$manifest | ConvertTo-Json -Depth 6 | Set-Content $manPath -Encoding UTF8

Write-Output ("清单已写：{0}（版本 {1}）" -f $manPath, $version)
Write-Output ("模型 {0} 个 / 组件 {1} 个 / 已扫描条目 {2}" -f $models.Count, $compOut.Count, $script:added)
$compOut | Format-Table id,label,fileCount,sizeMB,defaultOn -AutoSize | Out-String | Write-Output

if ($zip) {
  $zip.Dispose()
  $mb = [math]::Round((Get-Item $zipPath).Length / 1MB, 1)
  Write-Output ("载荷完成：payload.zip {0} MB，条目 {1}" -f $mb, $script:added)
}
if ($zipVoice) {
  $zipVoice.Dispose()
  $vmb = [math]::Round((Get-Item $voiceZipPath).Length / 1MB, 1)
  Write-Output ("语音包完成：voice.zip {0} MB" -f $vmb)
}

# 调试：导出条目清单（MUTSUMI_DUMP=路径），排查体积异常时用
if ($env:MUTSUMI_DUMP) {
  $lines = foreach ($e in $script:entryComp.Keys) { "{0}`t{1}`t{2}" -f $script:entryComp[$e], $script:entrySize[$e], $e }
  $lines | Set-Content $env:MUTSUMI_DUMP -Encoding UTF8
  Write-Output ("条目清单已导出：{0}" -f $env:MUTSUMI_DUMP)
}
