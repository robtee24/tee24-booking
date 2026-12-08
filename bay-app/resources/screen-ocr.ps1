# Tee24 Bay Kiosk screen reader.
# Persistent worker: reads one command per line on stdin, writes one JSON line per command on stdout.
#   scan            -> capture the primary screen, OCR it, emit { ok, w, h, ms, lines:[{text,x,y,w,h}] }
#   capture         -> same as scan, plus png (base64 PNG of the screen, downscaled to <= 1600 px wide)
#                      used for league scorecard submissions
#   look            -> capture only, no OCR: emit { ok, w, h, ms, thumb } (cheap; play detection)
#   quit            -> exit
# scan and look also return `thumb`: the screen shrunk to 96x54, base64 of the raw
# 24-bit BGR rows. The kiosk compares consecutive thumbs to tell whether anything
# is happening in GSPro (a shot being played) when nobody touches the mouse.
# Uses the Windows built-in OCR engine (Windows.Media.Ocr); no install needed.

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Runtime.WindowsRuntime
# Capture physical pixels (the kiosk PCs run at 125-150% scaling).
Add-Type -Namespace Tee24 -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[void][Tee24.Dpi]::SetProcessDPIAware()
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType = WindowsRuntime]
$null = [System.WindowsRuntimeSystemExtensions]

# Helper to await WinRT IAsyncOperation<T> from PowerShell.
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($op, $resultType) {
  $m = $asTaskGeneric.MakeGenericMethod($resultType)
  $task = $m.Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  return $task.Result
}

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US')) }
if (-not $engine) { Write-Output '{"ok":false,"error":"no OCR engine"}'; exit 1 }
$maxDim = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
if ($maxDim -le 0) { $maxDim = 2600 }

function Capture-Screen {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap -ArgumentList ([int]$b.Width), ([int]$b.Height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $g.Dispose()
  return $bmp
}

function Png-Base64([System.Drawing.Bitmap]$bmp, [int]$maxW) {
  $src = $bmp
  if ($bmp.Width -gt $maxW) {
    $scale = $maxW / $bmp.Width
    $src = New-Object System.Drawing.Bitmap $bmp, ([int]($bmp.Width * $scale)), ([int]($bmp.Height * $scale))
  }
  $ms = New-Object System.IO.MemoryStream
  $src.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $b64 = [Convert]::ToBase64String($ms.ToArray())
  $ms.Dispose()
  if ($src -ne $bmp) { $src.Dispose() }
  return $b64
}

$thumbW = 96; $thumbH = 54   # 96 * 3 bytes is a multiple of 4, so rows carry no padding
function Thumb-Base64([System.Drawing.Bitmap]$bmp) {
  $small = New-Object System.Drawing.Bitmap -ArgumentList $thumbW, $thumbH, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($small)
  # HighQualityBilinear averages the source pixels under each cell (plain Bilinear would sample).
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
  $g.DrawImage($bmp, (New-Object System.Drawing.Rectangle 0, 0, $thumbW, $thumbH), 0, 0, $bmp.Width, $bmp.Height, [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose()
  $d = $small.LockBits((New-Object System.Drawing.Rectangle 0, 0, $thumbW, $thumbH), [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $bytes = New-Object byte[] ($thumbW * $thumbH * 3)
  [System.Runtime.InteropServices.Marshal]::Copy($d.Scan0, $bytes, 0, $bytes.Length)
  $small.UnlockBits($d)
  $small.Dispose()
  return [Convert]::ToBase64String($bytes)
}

function Ocr-Bitmap([System.Drawing.Bitmap]$bmp) {
  # Downscale if larger than the engine allows (rare: >  ~10k px).
  $scale = 1.0
  if ($bmp.Width -gt $maxDim -or $bmp.Height -gt $maxDim) {
    $scale = [Math]::Min($maxDim / $bmp.Width, $maxDim / $bmp.Height)
    $nb = New-Object System.Drawing.Bitmap $bmp, ([int]($bmp.Width * $scale)), ([int]($bmp.Height * $scale))
    $bmp.Dispose(); $bmp = $nb
  }
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $ms.Position = 0
  $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $sb = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $res = Await ($engine.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
  $lines = New-Object System.Collections.ArrayList
  foreach ($l in $res.Lines) {
    $x1 = [double]::MaxValue; $y1 = [double]::MaxValue; $x2 = 0.0; $y2 = 0.0
    foreach ($w in $l.Words) {
      $r = $w.BoundingRect
      if ($r.X -lt $x1) { $x1 = $r.X }; if ($r.Y -lt $y1) { $y1 = $r.Y }
      if ($r.X + $r.Width -gt $x2) { $x2 = $r.X + $r.Width }; if ($r.Y + $r.Height -gt $y2) { $y2 = $r.Y + $r.Height }
    }
    # OCR occasionally emits control characters (e.g. BEL) that ConvertTo-Json
    # does not escape and JSON.parse rejects; strip them.
    $text = [regex]::Replace([string]$l.Text, '[\x00-\x1F\x7F]', '')
    [void]$lines.Add([ordered]@{ text = $text; x = [int]($x1 / $scale); y = [int]($y1 / $scale); w = [int](($x2 - $x1) / $scale); h = [int](($y2 - $y1) / $scale) })
  }
  $sb.Dispose(); $ms.Dispose()
  return ,$lines
}

Write-Output '{"ok":true,"ready":true}'
[Console]::Out.Flush()

while ($true) {
  $cmd = [Console]::In.ReadLine()
  if ($null -eq $cmd -or $cmd -eq 'quit') { break }
  if ($cmd -ne 'scan' -and $cmd -ne 'capture' -and $cmd -ne 'look') { continue }
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    $bmp = Capture-Screen
    $w = $bmp.Width; $h = $bmp.Height
    # A failed thumb must never cost the scan; the kiosk treats a missing one as "no reading".
    $thumb = $null
    try { $thumb = Thumb-Base64 $bmp } catch { $thumb = $null }
    if ($cmd -eq 'look') {
      $bmp.Dispose()
      $out = [ordered]@{ ok = $true; w = $w; h = $h; ms = $sw.ElapsedMilliseconds }
      if ($null -ne $thumb) { $out.thumb = $thumb }
      Write-Output (ConvertTo-Json $out -Compress -Depth 4)
      [Console]::Out.Flush()
      continue
    }
    $png = $null
    if ($cmd -eq 'capture') { $png = Png-Base64 $bmp 1600 }
    # Ocr-Bitmap may dispose/replace $bmp when downscaling, so the PNG and thumb are taken first.
    $lines = Ocr-Bitmap $bmp
    $bmp.Dispose()
    $out = [ordered]@{ ok = $true; w = $w; h = $h; ms = $sw.ElapsedMilliseconds; lines = $lines }
    if ($null -ne $thumb) { $out.thumb = $thumb }
    if ($null -ne $png) { $out.png = $png }
    Write-Output (ConvertTo-Json $out -Compress -Depth 4)
  } catch {
    Write-Output (ConvertTo-Json ([ordered]@{ ok = $false; error = $_.Exception.Message }) -Compress)
  }
  [Console]::Out.Flush()
}
