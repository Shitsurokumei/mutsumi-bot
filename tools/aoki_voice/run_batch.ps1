param([Parameter(Mandatory=$true)][string]$Tag)
$ErrorActionPreference = 'Stop'
$env:PYTHONUTF8 = $null
Remove-Item Env:PYTHONUTF8 -ErrorAction SilentlyContinue
$env:PYTHONIOENCODING = 'utf-8'
$py = 'M:\睦子米\tts\runtime\python.exe'
$bs = 'M:\睦子米\tools\aoki_voice\build_dataset.py'
$raw = 'M:\睦子米\tmp\aoki_voice\raw'
$ds = "M:\睦子米\tmp\aoki_voice\dataset_$Tag"
$jobs = if ($Tag -eq 'a') {
  @(
    @('hinarin_radio_23_p01.m4a','radio23_p01'),
    @('hinarin_radio_23_p02.m4a','radio23_p02')
  )
} elseif ($Tag -eq 'b') {
  @(
    @('hinarin_radio_16_p01.m4a','radio16_p01')
  )
} elseif ($Tag -eq 'c') {
  @(
    @('hinarin_radio_18_p01.m4a','radio18_p01'),
    @('hinarin_radio_18_p02.m4a','radio18_p02')
  )
} elseif ($Tag -eq 'd') {
  @(
    @('hinarin_radio_19_p01.m4a','radio19_p01'),
    @('hinarin_radio_19_p02.m4a','radio19_p02')
  )
} else { @() }
$first = $true
foreach ($j in $jobs) {
  $args = @('-u', $bs, '--audio', (Join-Path $raw $j[0]), '--name', $j[1], '--mode', 'two', '--speakers', '2', '--threads', '16', '--dataset-dir', $ds)
  if ($first) { $args += '--reset'; $first = $false }
  Write-Host ("[batch $Tag] START " + $j[0])
  & $py @args
  Write-Host ("[batch $Tag] DONE " + $j[0] + " exit=" + $LASTEXITCODE)
}
Write-Host "[batch $Tag] ALL DONE"
