# Bench for the kiosk's second read of GSPro's scorecard rows (resources/screen-ocr.ps1, "Scorecard rows").
#
# Starts the kiosk's own screen reader the way the kiosk starts it and has it read every picture
# in cards/ with its `card-file` command: the code path of a league submission, on a picture file
# instead of the screen (live.ps1 does one card on the screen itself). What it read is written to read/<picture>.json ({ ok, w, h, ms, lines,
# rows }, the reader's answer without the thumbnail).
#
# A picture may have a file beside it, cards/<picture>.forget, holding a pattern: the reader then
# drops the lines of its full pass that match it before reading the rows again (its `forget`
# command). That stands in for a name the engine does not read on a real screen.
#
# Needs Windows: the reader is the Windows OCR engine. Run it on a bay PC, or on GitHub with the
# "Kiosk card bench" workflow, which uploads read/ as an artifact. The files in read/ are checked
# in, and lib/league/kiosk-card-read.test.ts gives them to the server's scorecard parser, so after
# a change to the reader: run this, copy read/ back into the repo, run the tests.
param([string]$In = "$PSScriptRoot\cards", [string]$Out = "$PSScriptRoot\read")
$worker = Join-Path $PSScriptRoot '..\..\resources\screen-ocr.ps1'
$cards = @(Get-ChildItem $In -Filter *.png | Sort-Object Name)
if ($cards.Count -eq 0) { Write-Host "No pictures in $In"; exit 1 }
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$commands = @()
foreach ($c in $cards) {
  $f = Join-Path $In ($c.BaseName + '.forget')
  if (Test-Path $f) { $commands += "forget $((Get-Content $f -Raw).Trim())" }
  $commands += "card-file $($c.FullName)"
  if (Test-Path $f) { $commands += 'forget' }
}
$commands += 'quit'
$answers = @($commands | powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $worker)
if ($answers.Count -lt $cards.Count + 1) {
  Write-Host "The reader answered $($answers.Count) times for $($cards.Count) pictures:"
  $answers | ForEach-Object { Write-Host $_ }
  exit 1
}
$utf8 = New-Object System.Text.UTF8Encoding $false
$failed = 0
for ($i = 0; $i -lt $cards.Count; $i++) {
  $json = $answers[$i + 1] -replace ',"thumb":"[^"]*"', ''   # answer 0 is the reader saying it is ready
  [System.IO.File]::WriteAllText((Join-Path $Out ($cards[$i].BaseName + '.json')), $json + "`n", $utf8)
  $r = $json | ConvertFrom-Json
  if (-not $r.ok) { $failed++; Write-Host "$($cards[$i].Name): FAILED $($r.error)"; continue }
  $rows = if ($r.rows.skipped) { "not read again ($($r.rows.skipped))" } else { ($r.rows.rows | ForEach-Object { "$($_.row) $($_.read)/$($_.numbers) in $($_.tries)$(if ($_.cells) { " ($($_.cells) from the middle)" })" }) -join ', ' }
  Write-Host "$($cards[$i].Name): $($r.ms) ms, $($r.rows.plain) -> $($r.lines.Count) lines; $rows"
}
exit $failed
