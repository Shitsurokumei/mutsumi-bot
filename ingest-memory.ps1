# ============================================================
#  记忆整理脚本 (ingest-memory)
#  把 memory/transcript.jsonl 里「尚未处理」的主号私聊，
#  分段交给本地模型提炼成长期记忆条目，写进 config.yaml 的标记区。
#
#  分段：每 12 条消息为一段，各自总结，避免一次压成几条丢掉细节。
# ============================================================

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$root = $PSScriptRoot
if (-not $root) { $root = Split-Path -Parent $MyInvocation.MyCommand.Path }

$memDir     = Join-Path $root 'memory'
# 记忆目录：memory-path.txt 里指定的位置优先（当前是 Y 盘），盘符不可用时退回本地 memory\
$memPathFile = Join-Path $root 'memory-path.txt'
if (Test-Path $memPathFile) {
    $cand = (Get-Content $memPathFile -Raw -Encoding UTF8).Trim()
    if ($cand) {
        $driveRoot = [IO.Path]::GetPathRoot($cand)
        if ($driveRoot -and (Test-Path $driveRoot)) { $memDir = $cand }
        else { Write-Host "  [注意] 记忆盘 $driveRoot 不可用，本次改用本地目录" -ForegroundColor Yellow }
    }
}
if (-not (Test-Path $memDir)) { New-Item -ItemType Directory -Path $memDir -Force | Out-Null }

# 用户称呼：main-name.txt（安装时写入），没有就用「对方」
$mainName = '对方'
$mnFile = Join-Path $root 'main-name.txt'
if (Test-Path $mnFile) { $v = (Get-Content $mnFile -Raw -Encoding UTF8).Trim(); if ($v) { $mainName = $v } }

$transcript = Join-Path $memDir 'transcript.jsonl'
$stateFile  = Join-Path $memDir 'state.json'
$digestFile = Join-Path $memDir 'digest.md'
$cfgPath    = Join-Path $root 'config.yaml'

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$chunkSize = 12

function Write-Ok($m)   { Write-Host "  [OK]   $m" -ForegroundColor Green }
function Write-Info($m) { Write-Host "  $m" -ForegroundColor Cyan }
function Write-Warn2($m){ Write-Host "  [注意] $m" -ForegroundColor Yellow }

if (-not (Test-Path $transcript)) {
    Write-Info '还没有任何记录，跳过整理。'
    exit 0
}

# ---------- 读取已处理进度 ----------
$processed = 0
if (Test-Path $stateFile) {
    try {
        $st = Get-Content $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $processed = [int]$st.processedLines
    } catch { $processed = 0 }
}

$allLines = @(Get-Content $transcript -Encoding UTF8 | Where-Object { $_.Trim() -ne '' })
$total = $allLines.Count
if ($total -le $processed) {
    Write-Info ("没有新对话（已有 {0} 条，已处理 {1} 条）" -f $total, $processed)
    exit 0
}

$newLines = $allLines[$processed..($total - 1)]
Write-Info ("发现 {0} 条新对话，按每 {1} 条一段提炼…" -f $newLines.Count, $chunkSize)

# ---------- 提炼用的提示词 ----------
$sysPrompt = @'
你是对话归档助手。从给定对话中提炼值得长期记住的信息，写成简短条目。

对话格式是「说话人：内容」。说话人只有两个：
- 「{{MAIN_NAME}}」= 用户本人，你只记录关于他的事
- 「若叶睦」= 她自己

只保留这几类（都必须是关于{{MAIN_NAME}}的）：
- {{MAIN_NAME}}的事实变化（身体/健康状况、用药、行程、约定、事件、地点）
- {{MAIN_NAME}}与她的关系实质进展（包括被拒绝、被疏远这类负面转折）
- {{MAIN_NAME}}的偏好或忌讳

★ 最重要：绝不能张冠李戴。
- 若叶睦说的话、她的感受、她的动作（比如练琴手痛、回避祥子的话题），绝不能记成是{{MAIN_NAME}}的。
- 写每条之前，先确认这句话是谁说的、是谁的状态。
- 分不清归属的，宁可不记。

写法要求：
- 每条一行，以 "- " 开头
- 一律用若叶睦（「我」）的视角写，主语永远是若叶睦自己：
  · 「我」= 若叶睦（对话里标着「若叶睦」的那一侧）
  · 「他」= 用户（对话里标着「{{MAIN_NAME}}」的那一侧）
- 正确示例：
  - 我同意了他的好友申请
  - 他最近总是突然发消息给我
  - 他问起我们提交结婚申请的事
- 错误示例（绝对不能这样写）：
  - 我同意了她的QQ好友申请   ← 把用户当成了「我」，错
  - 她听说我们提交了结婚申请   ← 用「她」指自己，错
- 写完逐条自检：这条里「我」做的事，原文中是不是若叶睦做的？如果是用户做的，必须改成「他」。
- 不要用「她」「若叶睦」「二人」「他们」这类把自己摘出去的第三人称说法
- 每条 25 字以内，最多 5 条
- 用简体中文，不能出现错字、乱码、生僻符号、英文单词
- 每条必须来自对话原文真实出现过的事实，绝不能自己编
- 不要记录：寒暄、重复的话、猜测、对话原句、纯情绪词
- 同一件事只写一条

确实没有值得记的内容，就只输出 NONE。
'@
$sysPrompt = $sysPrompt.Replace('{{MAIN_NAME}}', $mainName)

# ---------- 逐段提炼 ----------
$blocks = @()     # @{ Head = '...'; Items = @('...') }
$seen   = @()     # 已收录条目，用于跨段去重

function Test-IsDup($item, $pool) {
    foreach ($b in $pool) {
        $setA = @($b.ToCharArray() | Select-Object -Unique)
        $setB = @($item.ToCharArray() | Select-Object -Unique)
        $inter = @($setA | Where-Object { $setB -contains $_ }).Count
        $union = @(@($setA + $setB) | Select-Object -Unique).Count
        if ($union -gt 0 -and ($inter / $union) -ge 0.6) { return $true }
    }
    return $false
}

$chunkIndex = 0
$chunkCount = [Math]::Ceiling($newLines.Count / $chunkSize)

for ($start = 0; $start -lt $newLines.Count; $start += $chunkSize) {
    $chunkIndex++
    $end = [Math]::Min($start + $chunkSize - 1, $newLines.Count - 1)
    $chunk = $newLines[$start..$end]

    # 组装这一段
    $sb = New-Object System.Text.StringBuilder
    $firstTs = $null; $lastTs = $null
    foreach ($ln in $chunk) {
        try { $rec = $ln | ConvertFrom-Json } catch { continue }
        $role = if ($rec.role -eq 'user') { $mainName } else { '若叶睦' }
        $txt = [string]$rec.text
        if (-not $txt) { continue }
        # 跳过模型跑偏产生的「用户：/你：」整段对话转储
        if ($txt -match '用户：' -and $txt -match '你：') { continue }
        if ($txt.Length -gt 400) { $txt = $txt.Substring(0, 400) + '…' }
        [void]$sb.AppendLine(($role + '：' + $txt))
        if ($rec.t) {
            $lt = ([datetime]$rec.t).ToLocalTime().ToString('HH:mm')
            if (-not $firstTs) { $firstTs = $lt }
            $lastTs = $lt
        }
    }
    $dialogue = $sb.ToString().Trim()
    if (-not $dialogue) { continue }

    Write-Info ("第 {0}/{1} 段（{2}~{3}）…" -f $chunkIndex, $chunkCount, $firstTs, $lastTs)

    $body = @{
        model    = 'deepseek-r1:14b'
        messages = @(
            @{ role = 'system'; content = $sysPrompt },
            @{ role = 'user';   content = $dialogue }
        )
        stream      = $false
        max_tokens  = 1500
        temperature = 0.3
    } | ConvertTo-Json -Depth 6

    $tmpReq  = Join-Path $env:TEMP 'mem_req.json'
    $tmpResp = Join-Path $env:TEMP 'mem_resp.json'
    [IO.File]::WriteAllText($tmpReq, $body, $utf8NoBom)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & curl.exe -sS --max-time 180 -X POST 'http://127.0.0.1:11434/v1/chat/completions' `
        -H 'Content-Type: application/json' --data-binary "@$tmpReq" -o "$tmpResp" 2>&1 | Out-Null
    $sw.Stop()
    Remove-Item $tmpReq -Force -ErrorAction SilentlyContinue

    $resp = $null
    if (Test-Path $tmpResp) {
        try { $resp = ([IO.File]::ReadAllText($tmpResp, [Text.Encoding]::UTF8)) | ConvertFrom-Json } catch {}
        Remove-Item $tmpResp -Force -ErrorAction SilentlyContinue
    }
    if (-not $resp -or -not $resp.choices) {
        Write-Warn2 '这一段模型没有返回结果，跳过。'
        continue
    }
    $content = [string]$resp.choices[0].message.content

    # 解析条目
    $items = @()
    foreach ($line in ($content -split "`r?`n")) {
        $t = $line.Trim()
        if ($t -match '^[-*]\s+(.+)$') {
            $item = $Matches[1].Trim().Trim('。')
            $item = ($item -replace [string][char]0xFFFD, '').Trim()
            if ($item.Length -lt 2) { continue }
            if ($item -match '^NONE$') { continue }
            if (Test-IsDup $item ($seen + $items)) { continue }
            $items += $item
        }
    }
    $items = @($items | Select-Object -First 5)
    Write-Host ("         {0:N1}s → {1} 条" -f $sw.Elapsed.TotalSeconds, $items.Count) -ForegroundColor DarkGray

    if ($items.Count -gt 0) {
        $seen += $items
        $blocks += @{ Head = ("【{0} 的对话】" -f $(if ($firstTs) { $firstTs } else { '未知时间' })); Items = $items }
    }
}

if ($blocks.Count -eq 0) {
    Write-Info '本次没有值得长期记住的内容。'
    [IO.File]::WriteAllText($stateFile, (@{ processedLines = $total } | ConvertTo-Json), $utf8NoBom)
    exit 0
}

# ---------- 写入 config.yaml 标记区 ----------
$cfgLines = [IO.File]::ReadAllLines($cfgPath, [Text.Encoding]::UTF8)
$si = -1; $ei = -1
for ($i = 0; $i -lt $cfgLines.Count; $i++) {
    if ($cfgLines[$i] -match '\[\[AUTO_MEMORY_START\]\]') { $si = $i }
    elseif ($cfgLines[$i] -match '\[\[AUTO_MEMORY_END\]\]') { $ei = $i }
}
if ($si -lt 0 -or $ei -lt 0 -or $ei -le $si) {
    Write-Warn2 'config.yaml 里找不到 [[AUTO_MEMORY_START]] / [[AUTO_MEMORY_END]] 标记，未写入。'
    exit 1
}

# 保留标记区里已有的旧内容
$oldBody = @()
for ($i = $si + 1; $i -lt $ei; $i++) {
    $l = $cfgLines[$i]
    if ($l -match '^\s*-\s+' -or $l -match '^\s*【.*】\s*$') { $oldBody += $l }
}

$final = @()
$final += $cfgLines[$si]
foreach ($l in $oldBody) { $final += $l }
foreach ($blk in $blocks) {
    $final += ("    " + $blk.Head)
    foreach ($b in $blk.Items) { $final += ("    - " + $b) }
}
$final += $cfgLines[$ei]

$out = @()
if ($si -gt 0) { $out += $cfgLines[0..($si - 1)] }
$out += $final
if ($ei -lt $cfgLines.Count - 1) { $out += $cfgLines[($ei + 1)..($cfgLines.Count - 1)] }
[IO.File]::WriteAllLines($cfgPath, $out, $utf8NoBom)

# ---------- 人类可读摘要 ----------
$dg = New-Object System.Text.StringBuilder
foreach ($blk in $blocks) {
    [void]$dg.AppendLine("## " + $blk.Head)
    foreach ($b in $blk.Items) { [void]$dg.AppendLine("- $b") }
    [void]$dg.AppendLine('')
}
[IO.File]::AppendAllText($digestFile, $dg.ToString(), $utf8NoBom)

# ---------- 推进进度 ----------
[IO.File]::WriteAllText($stateFile, (@{ processedLines = $total } | ConvertTo-Json), $utf8NoBom)

Write-Ok ("本次写入 {0} 段，共 {1} 条记忆" -f $blocks.Count, $seen.Count)
foreach ($b in $seen) { Write-Host ("         - " + $b) -ForegroundColor Gray }
