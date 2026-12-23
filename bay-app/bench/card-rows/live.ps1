# The kiosk's `card` command on a live Windows screen: the whole path of a league submission,
# screen capture included (run.ps1 reads picture files and skips the capture).
#
# Puts cards/gustin-helvetica-1920.png on the screen in a borderless window on top of everything,
# asks the kiosk's screen reader for `card`, takes the window away, and writes the answer (without
# the screenshot and the thumbnail) to read/live-screen.json.
#
# The screen must be at least 1920 wide and 1080 high for the table to be in view; on a GitHub
# runner (Windows Server) the script sets that itself. On a 1080-high screen the settings footer
# of the picture is below the bottom edge, so only the table is read. Do not run it on a bay in
# use: the picture covers the screen for a few seconds.
param([string]$Card = "$PSScriptRoot\cards\gustin-helvetica-1920.png", [string]$Out = "$PSScriptRoot\read\live-screen.json")
Add-Type -AssemblyName System.Windows.Forms
$worker = Join-Path $PSScriptRoot '..\..\resources\screen-ocr.ps1'
# Windows Server only (a GitHub runner starts at 1024x768). The size is asked for after this and
# not before: Windows Forms remembers the first answer it gave.
if (Get-Command Set-DisplayResolution -ErrorAction SilentlyContinue) {
  try { Set-DisplayResolution -Width 1920 -Height 1080 -Force -ErrorAction Stop | Out-Null; Start-Sleep -Seconds 3 } catch { Write-Host "Could not change the screen size: $($_.Exception.Message)" }
}
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
Write-Host "Screen: $($b.Width)x$($b.Height)"
if ($b.Width -lt 1920 -or $b.Height -lt 1080) { Write-Host 'The screen is too small to show the card.'; exit 1 }

# The picture, shown by a second PowerShell so this one is free to ask for the read.
$viewer = @"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
`$img = [System.Drawing.Image]::FromFile('$Card')
`$f = New-Object System.Windows.Forms.Form
`$f.FormBorderStyle = 'None'; `$f.StartPosition = 'Manual'; `$f.TopMost = `$true; `$f.BackColor = 'Black'
`$f.Bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
`$p = New-Object System.Windows.Forms.PictureBox
`$p.Image = `$img; `$p.SizeMode = 'Normal'; `$p.Location = New-Object System.Drawing.Point 0, 0; `$p.Size = `$img.Size
`$f.Controls.Add(`$p)
[System.Windows.Forms.Application]::Run(`$f)
"@
$viewerFile = Join-Path $env:TEMP 'tee24-card-viewer.ps1'
Set-Content -Path $viewerFile -Value $viewer
$shown = Start-Process powershell.exe -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $viewerFile -PassThru
Start-Sleep -Seconds 6
try {
  $answers = @(@('card', 'quit') | powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $worker)
} finally {
  try { Stop-Process -Id $shown.Id -Force } catch {}
  Remove-Item $viewerFile -ErrorAction SilentlyContinue
}
if ($answers.Count -lt 2) { Write-Host "The reader did not answer: $answers"; exit 1 }
$r = $answers[1] | ConvertFrom-Json   # answer 0 is the reader saying it is ready
if (-not $r.ok) { Write-Host "FAILED $($r.error)"; exit 1 }
$hadPicture = ([string]$r.png).Length -gt 0
$json = ($answers[1] -replace ',"thumb":"[^"]*"', '') -replace ',"png":"[^"]*"', ''
New-Item -ItemType Directory -Force -Path (Split-Path $Out) | Out-Null
[System.IO.File]::WriteAllText($Out, $json + "`n", (New-Object System.Text.UTF8Encoding $false))
$rows = if ($r.rows.skipped) { "not read again ($($r.rows.skipped))" } else { ($r.rows.rows | ForEach-Object { "$($_.row) $($_.read)/$($_.numbers) in $($_.tries)" }) -join ', ' }
Write-Host "Live screen $($r.w)x$($r.h): $($r.ms) ms, screenshot $(if ($hadPicture) { 'taken' } else { 'MISSING' }), $($r.rows.plain) -> $($r.lines.Count) lines; $rows"
if (-not $hadPicture -or $r.rows.skipped) { exit 1 }
